# Horizonte de sucesos

Un descenso a un agujero negro trazado en tiempo real en el navegador: **https://alexitous.github.io/horizonte/**

Cada píxel es un rayo de luz integrado paso a paso en la métrica de Schwarzschild (WebGL2, sin librerías):

- Geodésicas nulas: `x'' = -3/2 · h² · x / r⁵` (equivalente a la ecuación de Binet de la relatividad general), integrador leapfrog con paso adaptativo.
- Disco de acreción delgado desde la ISCO (3 rₛ), rotación kepleriana, Doppler relativista, corrimiento gravitatorio y beaming `g⁴`.
- Cielo procedural con lente gravitatoria, bloom HDR multinivel, ACES, aberración cromática y grano.
- Historia por scroll en 6 capítulos con telemetría real (dilatación temporal, velocidad de escape, fuerza de marea) para 10 M☉, Sgr A* y M87*.
- Modo libre (arrastrar / rueda / pellizco), interruptores para apagar la relatividad o el Doppler y sonido generativo.

Parámetros de URL: `?scale=0.5` (resolución del trazador), `?steps=200`, `?snap` (cámara sin suavizado, para pruebas).

Pruebas: `npm i && xvfb-run -a node tools/shot.mjs [url] [--mobile]` y `xvfb-run -a node tools/interact.mjs`.
