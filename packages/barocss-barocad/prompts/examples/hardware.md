Example (hardware):
```barocad
gear g1 teeth=20 module=2 h=10 bore=8 at=[0,0,5]
gear g2 teeth=12 module=2 h=10 bore=6 at=[32,0,5] phase=15
shaft s1 steps=[[12,6],[8,24]] axis=z at=[0,0,0]
bearing b1 code="608" shaft=s1 step=2 against=start
mate mesh1 gear g1 g2 ratio=-20/12 axis=z
```
