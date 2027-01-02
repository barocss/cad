[Structural Frames & T-Slot] (common: [at=...] [rot=...] [color=...] [material=...])
frame <id> path=[[x,y,z],...] [segments=[[i,j],...]] [profile=rect|round|ibeam|channel|angle]
  [size=[w,h](rect/angle)|[h,w](ibeam/channel)|od=<e>] [wall=<e> web=<e>] [corner=miter|butt|cope] [tee=butt|cope|none] [gap=<e>] [closed=true]
tslot <id> path=[[x,y,z],...] [segments=[[i,j],...]] size=<e> [cells=1|2] [open_slots=0..4] [opening=<e> lip=<e> undercut=<e> depth=<e> bore=<e>] [corner=miter|butt|cope] [closed=true]
gusset <id> on <frameId> point=<idx> legs=[l1,l2] t=<e> [clip=<e>] [members=[i,j] offset=<e> along=1|-1]  # weld_bead needs clip>=leg
end_cap <id> on <frameId> member=<idx> [end=start|end] [fit=over|inset] t=<e>
frame_base_plate <id> on <targetId> [member=<idx>] [face=bottom|...] [center=[u,v]] w=<e> len=<e> t=<e>
  [r=<e>|corner_r=<e> bolts=4-bolt|2-bolt|none bolt_d=<e> margin=<e> angle=<deg> join=true]
frame_corner_bracket <id> leg_len=<e> leg_h=<e> w=<e> t=<e> [style=twin-side|center|none] [gusset_t=<e> bolt_d=<e>]
  [slot_len=<e> holes=1|2 axis=x|y|z]
frame_clamp <id> on <frameId> tube_d=<e> band_w=<e> t=<e> ear_len=<e> [style=u-strap|p-clip] [member=<idx>] [bolt_d=<e> standoff=<e>]
frame_lug <id> on <frameId> w=<e> h=<e> t=<e> hole_d=<e> [style=single|clevis] [clevis_gap=<e>] [member=<idx>]
frame_splice <id> on <frameId> len=<e> w=<e> t=<e> bolt_d=<e> [member=<idx>] [chamfer=<e> bolts_per_side=<n> rows=1|2 seam_span=<e> pitch=<e> row_gauge=<e>]
weld_bead <id> on <frameId> {member=<idx> end=start|end | gusset=<id>} leg=<e> [inner=true]  # cap= not supported

[Sheet Metal] (front=+X, back=-X, left=+Y, right=-Y)
sheet <id> from <sketchId> t=<e> [r=<e>] [k=0.5] [reverse=true]
sheet_convert <targetId> [t=<e>] r=<e> [k=0.5] [face=top] [as <id>]
flange <targetId> edge=front|back|left|right|top|<key> len=<e> [angle=90] [r=<e>] [dir=up|down]
  [position=inside|outside|bend-outside] [measure=outer|inner|tangent] [corner=butt|partial|full|miter] [gap=<e>] [as <id>]
hem <targetId> edge=<e> [type=closed|open|teardrop|rolled] [len=<e>] [gap=<e>] [r=<e>] [angle=<deg>] [dir=up|down] [as <id>]
corner_relief <targetId> [type=circular|rectangular|obround|tear] [r=<e>|size=<e>] [edge=...] [as <id>]
sheet_jog <targetId> edge=<e> offset=<e> [len=<e> angle=<deg> r=<e> dir=up|down] [as <id>]
louver <targetId> w=<e> h=<e> [depth=<e>] [count=<n>] [spacing=<e>] [at=[x,y[,z]]] [face=top] [dir=up|down] [as <id>]
sheet_dimple <targetId> [shape=round|rectangle|hex] [size=<e> depth=<e> hole_d=<e>] [at=[u,v]] [face=...] [as <id>]  # at=[u,v] from bottom-left [0,0]
sheet_bead <targetId> {from=<sId>|path=[...]} [w=<e> depth=<e> draft=<deg> fillet_r=<e>] [face=...] [as <id>]
sheet_gusset <targetId> [w=<e> leg1=<e> leg2=<e> count=<n> stamped=true|false] [face=...] [as <id>]
sheet_extruded_hole <targetId> [d=<e> h=<e> wall=<e> flare=<mm>] [face=...] [as <id>]
sheet_knockout <targetId> d=<e> [od=<e> kerf=<e> tabs=<n>] [at=[u,v]] [tab_w=<e>] [face=...] [as <id>]
sheet_lance_tab <targetId> len=<e> w=<e> [bend_angle=<deg> hole_d=<e>] [face=...] [as <id>]
sheet_bridge_lance <targetId> len=<e> w=<e> h=<e> [leg_angle=<deg> count=<n> spacing=<e> angle=<deg> dir=up|down at=[u,v]] [face=...] [as <id>]
sheet_perforate <targetId> hole=<e> pitch=<e> [pitch_y=<e> bend_margin=<e> boundary=<sId>] [pattern=hex|round|square|slotted] [slot_len=<e>] [face=...] [as <id>]
sheet_lofted_flange <id> from [<s1>,<s2>] t=<e> r=<e> [k=0.5 forming=bent|formed facets=<1..32> seam_gap=<e>]
sheet_path_flange <id> {from=<sId>|path=[[x,y],...]} t=<e> r=<e> [width=<e>] [len=<e>] [corner_r=<e>] [side=left|right]  # corner_r > width-r-t on concave bends
