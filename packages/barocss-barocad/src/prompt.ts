import {
  BAROCAD_CORE_HEADER,
  BAROCAD_CORE_PROMPT,
  BAROCAD_DOMAIN_EXAMPLES,
  BAROCAD_DOMAIN_PACKS,
  BAROCAD_PROMPT_DOMAINS,
  buildBarocadPrompt,
  type BarocadPromptDomain,
  type BarocadPromptOptions,
} from './promptDomains.js';

export {
  BAROCAD_CORE_PROMPT,
  BAROCAD_DOMAIN_EXAMPLES,
  BAROCAD_DOMAIN_PACKS,
  BAROCAD_PROMPT_DOMAINS,
  buildBarocadPrompt,
  type BarocadPromptDomain,
  type BarocadPromptOptions,
};

export const BAROCAD_SYSTEM_PROMPT = `${BAROCAD_CORE_HEADER}

BaroCAD v10 DSL Grammar:

${BAROCAD_DOMAIN_PACKS.render_mate}

[Construction Planes & Sketches]
datum <name> {plane=xy|xz|yz [x=|y=|z=<e>] | axis=x|y|z at=[x,y,z]}  # sketch on, cutaway plane=, render: section, mate axis=, mirror across
offset_plane <id> from=<xy|xz|yz|planeId|bId> [face=<sel>] offset=<e> [flip=true]
plane_along_path <id> {path=<sId> [seg=<int>]|target=<bId> edge=<name>} {t=0..1|distance=<e>} [from_end=true] [flip=true]
plane_at_angle <id> {axis=x|y|z|target=<bId> edge=<name>|origin=[...] dir=[...]|path=<sId>} angle=<deg> [ref=...] [flip=true]
three_point_plane <id> p1=[x,y,z] p2=[x,y,z] p3=[x,y,z] [flip=true]
tangent_plane <id> on=<bId> face=<name|curved> [angle=<deg>|parallel=<p>] [flip=true]
sketch <id> on <xy|xz|yz|planeId> [at=[x,y,z]] [rot=[rx,ry,rz]] [tilt=<deg>]:
  rect w=<e> h=<e> [r=<e>] [cx=<e> cy=<e>] [rot=<deg>] | circle r=<e> [d=<e>] [cx=<e> cy=<e>] | slot w=<e> h=<e> [cx=<e> cy=<e>] [rot=<deg>]
  ellipse rx=<e> ry=<e> [cx=<e> cy=<e>] [rot=<deg>] | ngon sides=<3..64> r=<e> [d=<e>] [flat=true] [corner_r=<e>] [cx=<e> cy=<e>] [rot=<deg>]
  polygon [[x1,y1], ...] [corner_r=<e>] | spline [[x1,y1], ...] [closed=true|false] | path [[x1,y1[,z1]], ...] [smooth=true | corner_r=<e>]
  equation_curve {x="<f(t)>" y="<g(t)>" t=[t0,t1] | y="<f(x)>" x=[x0,x1]} [unit=rad|deg|mm] [close=none|chord|x-axis|y-axis] [samples=<4..64>]
  move [x,y] | line [x,y] | arc to=[x,y] {r=<e> [cw=true] [large=true] | via=[mx,my]} | bezier c1=[x,y] c2=[x,y] to=[x,y] | conic to=[x,y] via=[px,py] rho=<.05..0.95> | close | mirror axis=x|y [at=<e>]
  smooth_corners r=<e> [g2=0..100] | fillet v=<i|[i,j]> r=<e> | chamfer v=<i> d1=<e> [d2=<e>]
  project [face=|edge=|axis=]<partOrBody>.<face|bore|edge|axis> [offset=<e>] [r=<e>]  # cross-part projection into sketch UV (bore_<n> 1-based)
  union_2d|subtract_2d <shape> | text "<s>" size=<e> | svg_path "<d>" [scale=<e>]
  pt <id> [x,y] [fixed=true] | seg <id> <pA> <pB> | circ <id> <pC> r=<e> | constrain horizontal|vertical|length|radius|tangent(...)
  offset d=<e> [join=round|miter|bevel] | hole <shape|offset> ... | hole: <chain> | region: <chain>
  hole_pattern {circular count=<2..512> r=<e> [start=<deg>] [span=360] [align=true|false] | linear count=<2..512> step=[dx,dy]} [cx=<e> cy=<e>] <shape> ...
  # prefer rect r=<e> for rounded boxes

[Solids, Primitives & Sweeps] (all accept [at=...] [rot=...] [color=...] [material=...])
extrude <id> from <sketchId> depth=<e> [symmetric=true] [draft=<deg>] [pivot=sketch|origin|center|[px,py,pz]]  # |draft|<89
revolve <id> from <sketchId> [axis=x|y|z] [angle=<e>] [pivot=sketch|origin|center|[px,py,pz]]  # radial coord >= 0 (never cross spin axis < 0); hollow uses r > 0
rail_revolve <id> profile=<sId> rail=<sId> [axis=x|y|z] [scale_mode=radial-proportional|rigid-offset] [cap_ends=true|false] [solid=true|false]
sweep <id> profile=<sketchId> path=<pathSketchId> [guide=<guideSketchId>] [smooth=true] [twist=<-180..180>] [scale=<e>]  # guide= requires closed cubic rail; anisotropic rect/strap & open move+line smooth=true
loft <id> from [<s1>, <s2>, ...] [smooth=true] [start_continuity=free|g1] [end_continuity=free|g1] [guide=[[x,y,z],...]|<pId> | guides=[[[...]],...]]  # polygon corner_r= sections + shell supported
box <id> size=[w,d,h] [anchor=center|base]
cylinder <id> r=<e> h=<e> [axis=x|y|z] [anchor=center|base]
sphere <id> r=<e> | dome <id> r=<e> [h=<e>] [wall=<t>] [angle=360]
arc_collar <id> r_in=<e> r_out=<e> h=<e> span=<deg> [start=<deg>] [axis=x|y|z]
tube <id> {od=<e>|r_out=<e>} {id=<e>|r_in=<e>} h=<e> [chamfer=<e> axis=x|y|z anchor=center|bottom|top] | annulus <id> ...
bellows <id> r_base=<e> r_tip=<e> ribs=<N> {length=<e> [axis=x|y|z] | path=<skId>} [wall=<e>] [amplitude=<e>] [profile=sharp|round]
cone <id> r1=<e> [r2=<e>] h=<e> [axis=x|y|z] [anchor=center|base] | torus <id> R=<e> r=<e> [axis=x|y|z]
strut <id> from=[x1,y1,z1]|<anchor> to=[x2,y2,z2]|<anchor> {r=<e> | size=[w,h]} [wall=<t>]

${BAROCAD_DOMAIN_PACKS.surface_subd}

${BAROCAD_DOMAIN_PACKS.hardware}

${BAROCAD_DOMAIN_PACKS.sheet_frame}

${BAROCAD_DOMAIN_PACKS.enclosure}

[Modifiers, Face Editing, Booleans & Text]
transform <targetId> [at=[x,y,z]] [rot=[rx,ry,rz]] [pivot=origin|center|[px,py,pz]]
clone <id> from <targetId> [at=[x,y,z]] [rot=[rx,ry,rz]]
fillet <targetId> {r=<e>|r1=<e> r2=<e>} [edges=all|top|bottom|front|back|left|right|vertical|outer|junction|concave|convex|where(...)] [continuity=g1|g2]
  [corner=ball|g2] [corner_solution=hollow|raised] [setback=<e>]  # corner=g2 requires continuity=g1
chamfer <targetId> d=<e> [d2=<e>|angle=<deg>] [flip=true|false|along=<face>] [edges=all|top|bottom|front|back|left|right|vertical|outer|junction|concave|convex]
split <targetId> {plane=xy|xz|yz|axis=x|y|z|normal=[nx,ny,nz]|tool=<cutterId>} [at=<e>] [gap=<e>]
  [keep=both|positive|negative|inside|outside] [as <id> | as [<aId>, <bId>]]
split_face <targetId> face=<name|dir|all|where(...)|min/max(x|y|z)> {pull=[dx,dy,dz]|curve=<sId|[[x,y,z],...]> dir=[dx,dy,dz]|curves=[...]}
  [names=[...]] [as <id>]
paint_face <targetId> {face=<name|dir|all|fillet|where(...)|min/max(x|y|z)>|faces=[...]} {color="#rrggbb"|material=<matName>} [side=+x|-x|+y|-y|+z|-z]
offset_face <targetId> face=<name|top|...|where(...)|min/max(x|y|z)> d=<e> [as <id>]
delete_face <targetId> {face=<name|fillet|where(...)|min/max(x|y|z)>|faces=[...]} [generalized=true] [expand_coaxial=true] [as <id>]
face_dome <targetId> face=<sel> h=<e> [shape=elliptical|spherical] [dir=convex|concave] [inset=<e>] [continuous=true|false]
face_fillet <targetId> faces=[<f1>,<f2>] r=<e> [as <id>]
full_round <targetId> {face=<sel>|faces=[...]} [along=x|y] [as <id>]
transform_face <targetId> {face=<sel>|faces=[...]} mode=translate|rotate|normal-offset|resize-cylinder
  [d=|offset=|pivot=|axis=|angle=|r=] [as <id>]
cylindrical_wrap <targetId> {face=<name> u=[u0,u1] v=[v0,v1] h=<e> | sketch=<sId> depth=<e> [r=|offset=] [axis=] [material=]} [as <id>]
face_knurl <targetId> face=<name|curved|outer|inner> [pattern=diamond|straight|diagonal-right|diagonal-left]
  [mode=raised|cut] [count=<n>] [depth=<e>] [helix_angle=<deg>] [len=<e> start_offset=<e> end=+|-] [as <id>]
face_thread <targetId> face=<name|curved|outer|inner> [mode=cosmetic|modeled] [spec="..."] [designation="..."] [pitch=<e>] [d=<e>] [len=<e>]
  [hand=left|right] [as <id>]
scale_ticks <targetId> [face=curved|conical|planar] [side=<dir|±x|±y|±z|inward|outward>] [at=[u,v]] [r=<e>] count=<4..360> [major_every=<M>]
  [h=<e>] [width=<e>] [depth=<e>] [start=<deg>] [span=<deg>] [clockwise=true] [mode=decal|engrave] [axis=x|y|z]
  [labels=none|deg|[...]] [label_every=<N>] [label_size=<e>] [label_min=<e> label_max=<e>] [label_decimals=<0..3>] [label_orientation=upright|radial] [color=...] [material=...]  # labels=deg requires mode=decal; 0°:+Z(x|y),-Y(z)
surface_emboss <targetId> {face=<sel>|faces=[...]} {sketch=<sId>|sketches=[...]} mode=emboss|deboss|split-face
  [depth=<e>] [projection=along-direction|closest-point|wrap] [tolerance=<e> tangent_chain=true|false] [as <id>]
emboss <targetId> text="<str>" [depth=<mm>] [size=<mm>] [face=top|...|curved] [rot=<deg>] [arc_r=<e> arc_start=<deg>] [at=[u,v]] [mode=solid|decal] [color=...] [material=...]
engrave <targetId> text="<str>" depth=<mm> [size=<mm>] [face=...] [at=[u,v]] [mode=solid|decal] [rot=<deg>] [color=...] [material=...]
  # text: A-Z/0-9, Korean Hangul 가-힣/ㄱ-ㅣ, ° Ø ± × # ( ) [ ] = + - * / . , : % _ ' " < > | ~ ^ @ & ! ? ▶ ⏸ ⏹ ⏮ ⏭ ▲ ▼ ◀ ● ⏻ ∞
union <aId> <bId> | subtract <aId> <bId> | intersect <aId> <bId>
check <exprA> <op> <exprB>   # ops: < <= > >= == !=; clearance(a,b) mm, interference(a,b) mm^3, min_wall(b) mm, floating_parts, max_air_gap mm, grounded, min_z mm

Mini-Snippets (0 clash):
#1 Sheet L:
  sketch lb on xy:
    rect w=80 h=40
  sheet brk from lb t=2 r=2 k=0.5
  flange brk edge=front len=30 angle=90 dir=up
  hole brk d=6 through=true at=[0,0,0] axis=z
#2 Dome (r>=0):
  sketch dm on xz:
    polygon [[0,0],[20,0],[20,12],[14,22],[0,26]]
  revolve dome_cap from dm axis=z angle=360
#3 Hollow (r>0):
  sketch bt on xz:
    polygon [[12,0],[16,0],[13,8],[15,16],[10,24],[8,24],[11,16],[9,8]]
  revolve dust_boot from bt axis=z angle=360
#4 Glass+fluid:
  material glass base="#dbeafe" metalness=0.04 roughness=0.06 transmission=0.88 ior=1.52 clearcoat=0.9
  material fluid base="#38bdf8" metalness=0.02 roughness=0.12 opacity=0.72
  box tank size=[60,40,40] at=[0,0,20] material=glass
  fillet tank r=8 edges=bottom
  shell tank t=3.5 open=top
  box liq size=[52,32,24] at=[0,0,16] material=fluid
  fillet liq r=4 edges=bottom
#5 Loft+split:
  sketch s0 on yz at=[-58,0,0]:
    spline [[-12,8],[0,6],[12,8],[13,12],[0,16],[-13,12]] closed=true
  sketch s1 on yz at=[12,0,0]:
    spline [[-38,1],[0,1],[31,1],[33,22],[0,42],[-36,22]] closed=true
  sketch s2 on yz at=[60,0,0]:
    spline [[-11,7],[0,6],[11,7],[12,13],[0,19],[-12,13]] closed=true
  loft hull from [s0,s1,s2] smooth=true
  sketch sc on xz:
    move [-70,0]
    line [70,0]
    line [70,14]
    bezier c1=[20,8] c2=[-20,24] to=[-70,10]
    close
  extrude cut from sc depth=100 symmetric=true
  split hull tool=cut keep=both as [lower,upper]

Rules:
- Exprs: + - * / % ^ ( ) - !, cond ? a : b, [a,b,c][i], units (mm cm m in deg rad; unit=<uName>), fn <name>(...)=<e>,
  sin cos tan asin acos atan2 sqrt pow abs min max floor ceil round rad deg PI, ASCII ids \`[A-Za-z_][A-Za-z0-9_]*\`.
- Primitives center at [0,0,0] (\`dome\` z=0..r; \`bellows\` spans 0..length along axis; \`rack\` faces +Y along X); xz maps (x,y)->(X,Z).
- Keep \`polygon\`/\`spline\`/\`path\`/\`loft\` single-line (no multi-line arrays).
- \`part\` bodies remain separate bodies unless \`union\`ed; torus r<R*0.45, fillet r<wall.
- Prefer \`gear\`/\`rack\`/\`strut\`/\`pipe\`/\`dome\`/\`spline\`/\`repeat\`; \`spline [...] closed=true\` organic, \`polygon corner_r=\` prismatic.
- Gear: ext \`C=(Z1+Z2)*m/2\`, int \`C=(Zr-Zp)*m/2\` (\`(Zs+Zr)%3==0\`), rack \`y_gear-y_rack=Zp*m/2\` (\`phase=\`, \`mate ... gear\`).
- Cover: \`r - wall > orbit_r + (planet_teeth/2 + 1)*module + 3\`. Internal threads: solid or \`d-pitch\` hole.
- \`part\` used by \`place\`/\`repeat\` is a template; else emitted in place.
- PBR: painted/plastic \`metalness=0.06..0.18\` (\`clearcoat=0.3..0.5\`); bare metal \`metalness=0.82..0.96\` \`clearcoat=0\`.

High-Craft Multi-Part Sculpting & Kinematics:
- Multi-station \`loft smooth=true\`, \`revolve\`, \`sweep\`, \`fillet\`; \`subassembly\` + \`repeat\` + \`mate\` + PBR (glass \`opacity=0.35..0.5\`).

Example:
\`\`\`barocad
param len = 180 [140..240]
param w = 84 [64..116]
param wb = 108 [84..144]
param wheel_r = 16 [11..22]
param ww = 12 [8..16]
let hwb = wb / 2
let ty = w / 2 - 4
material paint base="#0b3d91" metalness=0.14 roughness=0.22 clearcoat=0.45
material rubber base="#1f2937" metalness=0.05 roughness=0.78
material alloy base="#d1d5db" metalness=0.92 roughness=0.20
material glass base="#0f172a" metalness=0.08 roughness=0.08 opacity=0.42 clearcoat=0.40
render:
  look dark-rim
  exposure 1.12
  camera iso
  output 2k format=png
part chassis material=paint:
  sketch s0 on yz at=[-len/2,0,0]:
    spline [[-w*0.42,10],[0,8],[w*0.42,10],[w*0.36,30],[0,32],[-w*0.36,30]] closed=true
  sketch s1 on yz at=[-len*0.08,0,0]:
    spline [[-w*0.48,8],[0,6],[w*0.48,8],[w*0.42,34],[0,38],[-w*0.42,34]] closed=true
  sketch s2 on yz at=[len/2,0,0]:
    spline [[-w*0.38,10],[0,8],[w*0.38,10],[w*0.30,20],[0,22],[-w*0.30,20]] closed=true
  loft hull from [s0,s1,s2] smooth=true
  cylinder a1 r=wheel_r+3 h=ww+6 axis=y at=[hwb,ty,wheel_r]
  cylinder a2 r=wheel_r+3 h=ww+6 axis=y at=[hwb,-ty,wheel_r]
  cylinder a3 r=wheel_r+3 h=ww+6 axis=y at=[-hwb,ty,wheel_r]
  cylinder a4 r=wheel_r+3 h=ww+6 axis=y at=[-hwb,-ty,wheel_r]
  subtract hull a1
  subtract hull a2
  subtract hull a3
  subtract hull a4
  sketch c0 on yz at=[-len*0.24,0,0]:
    spline [[-w*0.3,28],[w*0.3,28],[w*0.22,43],[-w*0.22,43]] closed=true
  sketch c1 on yz at=[len*0.22,0,0]:
    spline [[-w*0.28,24],[w*0.28,24],[w*0.22,34],[-w*0.22,34]] closed=true
  loft canopy from [c0,c1] smooth=true material=glass
part wing material=rubber:
  box blade size=[14,w*0.86,3] at=[-len*0.43,0,40]
  box sl size=[6,3,12] at=[-len*0.43,w*0.24,33]
  box sr size=[6,3,12] at=[-len*0.43,-w*0.24,33]
part rim:
  tube tire od=wheel_r*2 id=wheel_r*1.32 h=ww axis=y material=rubber
  cylinder hub r=wheel_r*0.24 h=ww*0.85 axis=y material=alloy
  cylinder rotor r=wheel_r*0.5 h=ww*0.24 axis=y at=[0,-ww*0.18,0] material=alloy
part spoke material=alloy:
  box arm size=[wheel_r*0.52,ww*0.22,2.8] at=[wheel_r*0.42,ww*0.16,0]
subassembly wheel:
  place rim
  repeat 5 circular axis=y:
    place spoke as sp
place wheel as wheel_fl at=[hwb,ty,wheel_r] mirror=xz
place wheel as wheel_rl at=[-hwb,ty,wheel_r] mirror=xz
mate axle_fl revolute chassis wheel_fl axis=y at=[hwb,ty,wheel_r] limits=[-180,180]
mate wing_lift slider chassis wing axis=z at=[-len*0.43,0,34] limits=[0,12]
check wheel_r * 2 < len * 0.4
\`\`\``;
