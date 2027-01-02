Example (surface_subd):
```barocad
sketch s0 on yz at=[-30,0,0]:
  circle r=10
sketch s1 on yz at=[30,0,0]:
  ellipse rx=16 ry=8
loft duct from [s0,s1] smooth=true
shell duct t=2 open=none
subd_box pod size=[24,18,14] at=[0,35,7] divs=2 level=2
```
