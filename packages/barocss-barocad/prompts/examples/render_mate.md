Example (render_mate):
```barocad
material al preset=aluminum_anodized_black finish=brushed_metal finish_axis=y
render:
  look dark-rim
  camera iso
  section y offset=0 outline="#7db4ff" outline_width=2
part base material=al:
  box body size=[60,40,12] at=[0,0,6]
part lid material=al:
  box cap size=[60,40,6] at=[0,0,15]
place base as b1
place lid as l1
mate hinge revolute b1 l1 axis=y at=[-30,0,12] limits=[0,110] damping=0.2
```
