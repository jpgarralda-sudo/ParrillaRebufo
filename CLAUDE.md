# Monza_Web

Web de fondo controlada por scroll con estetica de ordenador de pelicula antigua (wireframe verde sobre negro,
scanlines, vineta, parpadeo CRT) y un modal con la carrera real WEC 2023, 6 Horas de Monza.

## Ejecutar
- Modulos ES y fetch: no funciona con file://.
- `python -m http.server 8765` en la raiz y abrir http://localhost:8765. Sin build ni backend.
- Pruebas: `?p=0.95&t=30&focus=0&shot` congela la web (p = scroll 0..1, t = tiempo de carrera). `window.__app` para depurar.

## Stack
three.js 0.187 y GSAP 3.15 + ScrollTrigger vendorizados en `vendor/` con importmap. JavaScript puro, sin dependencias nuevas.

## Estructura
- `index.html`: canvas `#gl`, capas `#crt`, `#hud`, `#captions`, `#circles`, `#tower`, `#camnav`, `#scroller` (600vh), boton `#dash-open`, modal `#dash`.
- `css/style.css`: variables `--g` (verde) y `--am` (ambar); estilos del modal al final.
- `js/main.js`: escena, vectorizado (relleno negro + `EdgesGeometry`, color por regex `^Monza_([A-Za-z]+)`), camara unica con 5 modos
  (frontal, sector, cenital, dron, mapa) mezclados con `computeWeights(p)`, HUD, scroll y carga diferida del modal.
- `js/race.js`: carrera procedural (`createRace`): perfil de velocidad, adelantamientos guionizados sin solapes ni retrocesos, `place(s, lane)`.
- `js/dashboard.js`: modal de la carrera real. Reutiliza `scene`/`renderer` para el mapa (render con scissor) y dibuja los coches como circulos en un canvas 2D.
- `assets/`: `circuit.glb`, `cars.glb` (nodos `CarX_01..10`), `track.json` (806 puntos), `monza2023.json` (datos reales, en .gitignore).

## Decisiones que no hay que romper
- El reloj `raceT` avanza en `gsap.ticker`, independiente del scroll. El scroll solo mueve la camara (`sp.p`, suavizado con `gsap.to`).
- Vectores up separados (`UP_Y`, `UP_NZ`) para que el dron no quede boca abajo.
- Todas las camaras siguen al coche `focus` (CAR 01 por defecto) a traves de `fp` suavizado.
- Modal: posiciones exactas solo al cruzar lineas de sector; entre lineas, estimadas con `race.sRef`. Adelantamientos: misma clase, sin boxes ni safety car.

## Limitaciones aceptadas
- En el mapa principal los circulos pueden retroceder un poco (`MAP_SPREAD 2.4`).
- El circuito es un modelo a escala, no la geometria real de Monza.
- Coches 51, 8 y 56: 40-50 s menos que el tiempo oficial (probables sanciones), el orden final puede diferir.

## Datos y licencia
`assets/monza2023.json` es un snapshot de OpenWEC con licencia propietaria (Al Kamel Systems). No subirlo ni publicar la web hasta tener permiso.

## Pendiente (sin confirmar con el usuario)
- Codigo muerto: `makeVectorCar` y el parametro `track` pasados al modal, `refreshColors()` vacia, `COLORS` en race.js.
- Ficheros sin uso: `assets/cars.json`, `scene.json`, `views.json`, `director.json`.
- README desactualizado (puerto, carrera de 48 s, JSON sin uso, antialiasing).

## Preferencias
- Respuestas en espanol, detalladas y justificadas, sin emojis ni relleno.
- Codigo, comentarios, nombres y commits en ingles.
- Confirmar antes de cambios grandes, reescrituras o borrados. No inventar: si no se sabe, preguntar.
