Example (enclosure):
```barocad
box case size=[80,50,24] at=[0,0,12]
fillet case r=3 edges=vertical
shell case t=2.5 open=top
boss case od=8 id=3 h=10 at=[28,15] face=floor ribs=4 rib_t=1.2 rib_h=6 rib_len=4
hole case d=4 at=[0,25,12] axis=y cs_d=7.5 cs_angle=90
box pcb size=[60,36,2] at=[0,0,14]
check clearance(case, pcb) >= 0
```
