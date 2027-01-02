Example (sheet_frame):
```barocad
sketch plate_sk on xy:
  rect w=80 h=40
sheet brk from plate_sk t=2 r=2 k=0.5
flange brk edge=front len=30 angle=90 dir=up
hole brk d=6 through=true at=[0,0,0] axis=z
sheet_perforate brk hole=4 pitch=10 pattern=hex bend_margin=6
```
