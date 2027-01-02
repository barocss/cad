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
