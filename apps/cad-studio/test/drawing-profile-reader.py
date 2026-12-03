"""Read actual Drawings downloads. Run with 'sheets' (pypdf) or 'dxf' (ezdxf) and the flow output directory."""
from collections import Counter
import json
import math
import sys
import xml.etree.ElementTree as ET
from pathlib import Path


def read_svg(path, number, thickness):
    root = ET.parse(path).getroot()
    assert root.tag == '{http://www.w3.org/2000/svg}svg'
    assert [root.get(k) for k in ('width', 'height', 'viewBox')] == ['297mm', '210mm', '0 0 297 210']
    groups = root.findall(".//{*}g[@class='view']")
    views = {g.get('data-view') for g in groups}
    assert views == ({'front', 'iso'} if number == 1 else {'top'}), views
    name = 'front' if number == 1 else 'top'
    group = next(g for g in groups if g.get('data-view') == name)
    lines = [tuple(float(line.attrib[k]) for k in ('x1', 'y1', 'x2', 'y2')) for line in group.findall('{*}line')
             if line.get('stroke-dasharray') is None]
    xs = [x for x1, _, x2, _ in lines for x in (x1, x2)]
    ys = [y for _, y1, _, y2 in lines for y in (y1, y2)]
    assert math.isclose(max(xs) - min(xs), 80, abs_tol=0.001)
    assert math.isclose(max(ys) - min(ys), thickness if number == 1 else 40, abs_tol=0.001)
    labels = [''.join(t.itertext()) for t in root.findall(".//{*}g[@class='dimension']/{*}text")]
    inch = f'{thickness/25.4:.4f}'.lstrip('0')
    expected = ([f'{thickness:.3f} [{inch}]', '80.000 [3.1496]'] if number == 1 else
                ['40.000 [1.5748]', '20.000 [.7874]', '40.000 [1.5748]',
                 'Ø4.000 THRU  CBORE Ø8.000 × 4.000 DEEP [Ø.1575 THRU  CBORE Ø.3150 × .1575 DEEP]'])
    assert Counter(labels) == Counter(expected), (labels, expected)
    return lines, labels


def check_pages(directory, stage, thickness):
    from pypdf import PdfReader
    profiles = [read_svg(directory / f'{stage}-sheet-{n}.svg', n, thickness) for n in (1, 2)]
    strokes_with_text = {}
    for mode in ('text', 'outline'):
        reader = PdfReader(directory / f'{stage}-{mode}.pdf', strict=True)
        assert reader.pdf_header == '%PDF-1.4' and len(reader.pages) == 2
        for n, (page, (lines, labels)) in enumerate(zip(reader.pages, profiles), 1):
            assert all(math.isclose(float(pt) * 25.4 / 72, mm, abs_tol=0.001)
                       for pt, mm in zip(page.mediabox, (0, 0, 297, 210)))
            ops = page.get_contents().operations
            matrices = [list(map(float, args)) for args, op in ops if op == b'cm']
            assert len(matrices) == 1
            assert all(abs(a-b) < 0.0001 for a, b in zip(matrices[0], (72/25.4, 0, 0, -72/25.4, 0, 210*72/25.4)))
            # These front/top straight edges must occupy the same sheet coordinates in the PDF.
            pairs = {tuple(map(float, [*a, *b])) for (a, op1), (b, op2), (_, paint) in zip(ops, ops[1:], ops[2:])
                     if (op1, op2, paint) == (b'm', b'l', b'S')}
            assert lines and all(line in pairs for line in lines), (stage, mode, n)
            printed = page.extract_text()
            strokes = sum(op == b'S' for _, op in ops)
            if mode == 'text':
                strokes_with_text[n] = strokes
                assert f'{n} OF 2' in printed and all(label in printed for label in labels), (printed, labels)
            else:
                assert not printed and not any(op == b'Tj' for _, op in ops)
                assert strokes >= strokes_with_text[n] + sum(len(label) for label in labels)
    return [labels for _, labels in profiles]


def ellipse_readback(ellipses, polylines):
    # For an ellipse arc the perpendicular distance to its chord peaks halfway
    # through the parameter interval. Positive endpoint tangents along a chord
    # shorter than a half turn keep that perpendicular foot on the segment.
    assert len(ellipses) == len(polylines) == 4
    assert sorted(round(e.dxf.major_axis.magnitude, 6) for e in ellipses) == [2, 4, 4, 4]
    worst = 0.0
    remaining = list(polylines)
    for entity in ellipses:
        curve = entity.construction_tool()
        assert math.isclose(curve.ratio, 1 / math.sqrt(3), abs_tol=1e-10)
        start, end = list(curve.vertices([curve.start_param, curve.end_param]))
        matches = [poly for poly in remaining if poly.vertices[0].dxf.location.distance(start) < 1e-8
                   and poly.vertices[-1].dxf.location.distance(end) < 1e-8]
        assert len(matches) == 1
        poly = matches[0]
        remaining.remove(poly)
        points = [vertex.dxf.location for vertex in poly.vertices]
        params = list(curve.params_from_vertices(points))
        assert all(pt.distance(on_curve) < 1e-8 for pt, on_curve in zip(points, curve.vertices(params)))
        span = 0.0
        for left, right, a, b in zip(points, points[1:], params, params[1:]):
            delta = (b - a) % math.tau
            assert 0 < delta < math.pi
            span += delta
            chord = right - left
            for t in (a, b):
                tangent = -math.sin(t) * curve.major_axis + math.cos(t) * curve.minor_axis
                assert tangent.dot(chord) > 0
            mid, = curve.vertices([a + delta / 2])
            deviation = (mid - left).cross(chord).magnitude / chord.magnitude
            worst = max(worst, deviation)
        assert math.isclose(span, (curve.end_param - curve.start_param) % math.tau, abs_tol=1e-8)
    assert worst <= 0.001, worst
    return worst


def check_dxf(directory, stage, thickness):
    import ezdxf
    result = {}
    ellipses = []
    for version in ('AC1015', 'AC1009'):
        for scope in ('sheet-1', 'sheet-2', 'section'):
            path = directory / f'{stage}-{scope}-{version}.dxf'
            doc = ezdxf.readfile(path)
            assert doc.dxfversion == version
            if version == 'AC1015':
                assert doc.header['$INSUNITS'] == 4
            else:
                assert b'$INSUNITS' not in path.read_bytes()
            model = doc.modelspace()
            audit = doc.audit()
            assert not audit.errors and not audit.fixes, (path.name, [entry.message for entry in audit.errors + audit.fixes])
            if scope == 'section':
                edges = list(model.query('LINE[layer=="VISIBLE"]'))
                points = [p for edge in edges for p in (edge.dxf.start, edge.dxf.end)]
                bounds = (min(p.x for p in points), max(p.x for p in points),
                          min(p.y for p in points), max(p.y for p in points))
                assert all(abs(a-b) < 0.001 for a, b in zip(bounds, (-20, 60, 0, thickness))), bounds
                # The counterbore opens at x=20 +/- 4 and ends 4 mm below the top.
                for x in (16, 24):
                    assert any(abs(e.dxf.start.x-x) < 0.001 and abs(e.dxf.end.x-x) < 0.001
                               and sorted(round(p.y, 3) for p in (e.dxf.start, e.dxf.end)) == [thickness-4, thickness]
                               for e in edges)
                assert not list(model.query('INSERT DIMENSION TEXT'))
                assert list(model.query('HATCH' if version == 'AC1015' else 'LINE[layer=="HATCH"]'))
            else:
                if scope == 'sheet-1':
                    if version == 'AC1015':
                        ellipses = list(model.query('ELLIPSE'))
                    else:
                        result['maxChordDeviationMm'] = ellipse_readback(ellipses, list(model.query('POLYLINE')))
                dimensions = list(model.query('DIMENSION'))
                labels = [d.dxf.text.replace('%%c', 'Ø') for d in dimensions]
                assert len(labels) == (2 if scope == 'sheet-1' else 4), labels
                lines, svg_labels = read_svg(directory / f'{stage}-{scope}.svg', int(scope[-1]), thickness)
                assert Counter(labels) == Counter(svg_labels)
                visible = [(e.dxf.start.x, 210-e.dxf.start.y, e.dxf.end.x, 210-e.dxf.end.y)
                           for e in model.query('LINE[layer=="VISIBLE"]')]
                for line in lines:
                    assert any(max(abs(a-b) for a, b in zip(line, edge)) < 0.001 for edge in visible), line
                result[f'{version}-{scope}'] = labels
    return result


if __name__ == '__main__':
    kind, directory = sys.argv[1:]
    if kind == 'sheets':
        import pypdf
        check, version = check_pages, pypdf.__version__
    elif kind == 'dxf':
        import ezdxf
        check, version = check_dxf, ezdxf.__version__
    else:
        raise SystemExit('Use sheets or dxf and a flow output directory.')
    reads = {stage: check(Path(directory), stage, height) for stage, height in [('before', 12), ('after', 14.625)]}
    print(json.dumps({'status': 'PASS', 'reader': kind, 'version': version, 'labels': reads}, ensure_ascii=False))
