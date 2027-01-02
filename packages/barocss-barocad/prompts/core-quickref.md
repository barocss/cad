Core DSL Quick Reference:
param <name> = <expr> [min..max] [type=length|angle|count|ratio] [unit=mm|cm|m|in|deg|rad] [label="<str>"]
let <name> = <expr> | fn <name>(<p1>, ...) = <expr>
variant <name>:
  param <name> = <expr> | suppress <id1>[, ...] | override <id> material=<mat>  # inherits base param range/meta
material <name> [preset=<id>] [base="#hex"] [metalness=0..1] [roughness=0.02..1] [opacity=0.05..1] [clearcoat=0..1] [finish=<id>]
  [clearcoat_roughness=...] [emissive="#hex" emissive_strength=...] [finish_scale=...] [finish_strength=...] [finish_axis=...] [brush_dir=...] [mapping=...] [transmission=...] [ior=...] [film=...] [alpha_cutout=...] [open_area=...]
part <name> [material=<m>] [process="<str>"] [finish_spec="<str>"] [tol="<str>"] [at=[x,y,z]] [rot=[rx,ry,rz]]:
  <geometry/let>
place <tpl> [as <id>] [on <target>.<face> [gap=<e>|flush|flush=true]] [coaxial=<host>.<bore|axis>]
  [at=[x,y,z]] [rot=[rx,ry,rz]] [mirror=xy|xz|yz [mirror_keep=true|false]] [material=<m>]
cutaway {plane=x|y|z [offset=<e>] [keep=positive|negative] | quadrant=[±a,±b] [offset=[o1,o2]]} [exclude=[id,...]]
explode {grid=true [z_ground=true|false] [gap=<e>] | axis=<x|y|z> [factor=<n>] [from=<id>]}
repeat <count> circular [axis=z|x|y] [span=360] [start=0] [center=[cx,cy,cz]]: # place
repeat <count> linear step=[dx,dy,dz]: # place
mate <id> <fastened|revolute|slider|cylindrical|gear> <partA> <partB> [ratio=<e>] [axis=x|y|z] [at=[x,y,z]] [limits=[min,max]]
datum <name> {plane=xy|xz|yz [x=|y=|z=<e>] | axis=x|y|z at=[x,y,z]}  # sketch on, cutaway plane=, render: section, mate axis=, mirror across
offset_plane <id> from=<xy|xz|yz|planeId|bId> [face=<sel>] offset=<e> [flip=true]
sketch <id> on <xy|xz|yz|planeId> [at=[x,y,z]] [rot=[rx,ry,rz]]:
  rect w=<e> h=<e> [r=<e>] [cx=<e> cy=<e>] | circle r=<e> [d=<e>] [cx=<e> cy=<e>] | slot w=<e> h=<e> [cx=<e> cy=<e>]
  polygon [[x1,y1], ...] [corner_r=<e>] | spline [[x1,y1], ...] [closed=true|false]
  move [x,y] | line [x,y] | arc to=[x,y] {r=<e> [cw=true] [large=true] | via=[mx,my]} | bezier c1=[x,y] c2=[x,y] to=[x,y] | close
  hole_pattern {circular count=<n> r=<e>|linear count=<n> step=[dx,dy]} <shape> ...
extrude <id> from <sketchId> depth=<e> [symmetric=true] [draft=<deg>] [pivot=...] | revolve <id> from <sketchId> [axis=x|y|z] [angle=<e>] [pivot=...]
sweep <id> profile=<sId> path=<pId> [guide=<gId>] [smooth=true] [twist=<deg>] [scale=<e>] | loft <id> from [<s1>,<s2>,...] [smooth=true] [start_continuity=...] [end_continuity=...] [guide=...|guides=...]
box <id> size=[w,d,h] [anchor=center|base] | cylinder <id> r=<e> h=<e> [axis=x|y|z] [anchor=center|base]  # solids accept [at=...] [rot=...] [color=...] [material=...]
sphere <id> r=<e> | dome <id> r=<e> [h=<e>] [wall=<t>] | cone <id> r1=<e> [r2=<e>] h=<e> [axis=x|y|z] | torus <id> R=<e> r=<e> [axis=x|y|z] | tube <id> {od=<e>|r_out=<e>} {id=<e>|r_in=<e>} h=<e>
strut <id> from=[x,y,z] to=[x,y,z] {r=<e>|size=[w,h]} [wall=<t>] | bellows <id> r_base=<e> r_tip=<e> ribs=<n> {length=<e>|path=<sId>} [wall=<t> amplitude=<e> profile=...]
emboss|engrave <targetId> text="<str>" [depth=<e> size=<e> face=<sel> at=[u,v] mode=solid|decal rot=<deg> arc_r=<e> arc_start=<deg> clockwise=true axis=x|y|z]
scale_ticks <targetId> [face=curved|conical|planar side=...] count=<n> [major_every=<m> r=<e> h=<e> width=<e> depth=<e> mode=decal|engrave axis=x|y|z start=<deg> span=<deg> clockwise=true]
  [labels=... label_every=<n> label_size=<e> label_min=<e> label_max=<e> label_decimals=<n> label_orientation=... label_up=... label_r=<e>]
import "<path>" as <alias> [params={...}] [at=[x,y,z]] [rot=[rx,ry,rz]] [color=...] [material=...]
fillet <targetId> {r=<e>|r1=<e> r2=<e>} [edges=all|top|bottom|vertical|outer] [continuity=g1|g2] [corner=ball|g2] [corner_solution=hollow|raised] [setback=<e>] | draft <targetId> angle=<deg> [axis=x|y|z]
chamfer <targetId> {d=<e>|d1=<e>} [d2=<e>|angle=<deg>] [flip=true|false|along=<face>] [edges=...] | scale <targetId> [factor=<e>] [x=<e> y=<e> z=<e>] [pivot=origin|center|[px,py,pz]] [as <id>]
transform <targetId> [at=[x,y,z]] [rot=[rx,ry,rz]] [pivot=origin|center|[px,py,pz]] | clone <id> from <targetId> [at=...] [rot=...] [color=...] [material=...]
defeature <targetId> [holes=true|<d>] [fillets=true|<r>] [chamfers=true|<w>] [pockets=true|<d>] [bosses=true|<d>] [keep_faces=[...]]
split_line <targetId> {face=<sel>|faces=[...]} [mode=intersection|silhouette|projection] [axis=x|y|z] [offset=<e>] [pull=x|y|z] [sketch=<sId>] [as <id>]
split <targetId> {plane=xy|xz|yz|axis=x|y|z|normal=[...]|tool=<id>} [at=<e>] [gap=<e>] [keep=both|positive|negative|inside|outside] [as <id>]
offset_face <targetId> face=<sel> d=<e> [as <id>] | delete_face <targetId> {face=<sel>|faces=[...]} [generalized=true] [expand_coaxial=true] [as <id>]
split_face <targetId> face=<sel> {pull=[...]|curve=<sId>|curves=[...]} [dir=[...]] [names=[...]] [as <id>] | paint_face <targetId> {face=<sel>|faces=[...]} [side=...] {color=|material=}
union <aId> <bId> | subtract <aId> <bId> | intersect <aId> <bId>
check <exprA> <op> <exprB>   # ops: < <= > >= == !=; clearance(a,b) mm, interference(a,b) mm^3, min_wall(b) mm, floating_parts, max_air_gap mm, grounded, min_z mm
