[Parameters, Materials & Render]
param <name> = <expr> [min..max] [type=length|angle|count|ratio] [unit=mm|cm|m|in|deg|rad] [label="<str>"]
let <name> = <expr> | fn <name>(<p1>, ...) = <expr>
variant <name>:
  param <name> = <expr> | suppress <id1>[, ...] | override <id> material=<mat>  # inherits base param range/meta
material <name> [preset=<id>] [base="#hex"] [metalness=0..1] [roughness=0.02..1] [opacity=0.05..1] [clearcoat=0..1] [clearcoat_roughness=0.02..1] [emissive="#hex"] [emissive_strength=0..20]
  presets: titanium_satin stainless_brushed aluminum_champagne aluminum_anodized_black gunmetal_satin chrome_mirror brass_turned brass_knurl copper_turned wire_mesh_steel cast_iron cast_aluminum
    walnut_oiled oak_natural carbon_twill_gloss leather_cognac rubber_matte ceramic_ivory borosilicate_glass sapphire_crystal acrylic_frosted
  [transmission=0..1] [ior=1..3] [film=0..1]
  [finish=none|carbon_weave|brushed_metal|cast_grain|knurled|leather_grain|bead_blasted|straight_knurl|wire_mesh|wood_grain|turned|machined|brushed|cast|sand-cast|blasted]
  [finish_scale=<num>] [finish_strength=0..1] [finish_axis=x|y|z] [brush_dir=u|v] [mapping=triplanar|radial|axis]  # finish=turned + finish_axis=x|y|z; non-none finish req.; wood_grain: 3D concentric cathedral veins
  [alpha_cutout=true|false|0..0.85] [open_area=0..0.85]  # requires finish=wire_mesh
render:
  look dark-rim | studio-white | matte-black | warm-hero | cad-clay
  exposure <0.3..2.5> | rim <0..3> | roughness <0.02..1> | edge_bevel <0..1.5> | background "#hex" | fov <10..120> | ground_shadow true|false
  camera iso|front|back|left|right|top|bottom|hero-low [pos=[x,y,z]] [target=[x,y,z]]
  section <x|y|z> offset=<mm> [flip=true] [outline="#hex"] [outline_width=<0.5..8>] | isolate <id|[...]> [ghost_opacity=<0.02..0.6>] | floor solid|dots|none
  turntable true|false [seconds=<1..60>] | output 1k|2k|4k [format=png|webp|mp4]
callout "<text>" at=<anchor|[x,y,z]> [offset=[dx,dy,dz]] [color="#hex"]
tour [<name>]:  # indented directives or inline | after step "<title>":
  step "<title>": camera <view|az= el=> [zoom=] | section <x|y|z> offset=<e>|none | isolate <id|[...]|none> | callout "<t>" at=<pt> [side=] | param <k>=<v> | caption "<t>" | duration=<s|3>

[Assembly, Placement, Mates & Studies]
part <name> [color=...] [material=<m>] [process="<str>"] [finish_spec="<str>"] [tol="<str>"] [at=[x,y,z]] [rot=[rx,ry,rz]]:
  <geometry/let>
subassembly <name> [color=...] [material=<m>] [at=...] [rot=...]:
  place <tpl> [as <id>] [at=...] [rot=...] [material=<m>] | repeat ... | mate ...
place <tpl> [as <id>] [on <target>.<face> [gap=<e>|flush|flush=true]] [coaxial=<host>.<bore|bore_<n>|shaft|axis|<face>>] [align=<target>.<face> [align_offset=<e>]] [tangent=<target>.<face|outer>]
  [at=[x,y,z]] [rot=[rx,ry,rz]] [mirror=xy|xz|yz [mirror_keep=true|false]]  # mirror reflects seed at/rot even if mirror_keep=false (pass pre-mirror coords)
  [pattern=linear(count=<n>,step=[dx,dy,dz])|circular(count=<n>,axis=x|y|z,span=360,start=0,center=[cx,cy,cz])] [material=<m>]
cutaway {plane=x|y|z [offset=<e>] [keep=positive|negative] | quadrant=[±a,±b] [offset=[o1,o2]]} [exclude=[id,...]]  # plane=x|y|z only (not xy|xz|yz); keep= invalid with quadrant
explode {grid=true [z_ground=true|false] [gap=<e>] | radial=true [factor=<n>] [from=<id>] [z_ground=true|false] | axis=<x|y|z> [factor=<n>] [from=<id>]}  # top-level; defaults: gap=15 z_ground=true factor=1.5 (>=1)
repeat <count> circular [axis=z|x|y] [span=360] [start=0] [center=[cx,cy,cz]]: # place
repeat <count> linear step=[dx,dy,dz]: # place <tpl> [as <b>] -> <b>_1..<n>
mate <id> <fastened|revolute|slider|cylindrical|gear> <partA> <partB> [ratio=<e>] [axis=x|y|z] [at=[x,y,z]] [limits=[min,max]] [effort=<Nm>] [velocity=<rad/s>] [damping=<Nm·s/rad>]
anchor <name> at=[x,y,z] [dir=[dx,dy,dz]]
study <name>:
  material steel | aluminum | pla | abs | titanium | carbon
  fix top | bottom | front | back | left | right
  load <forceN> on <top|bottom|front|back|left|right> [dir=[dx,dy,dz]]
