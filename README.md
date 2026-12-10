# Monza_Web

Web minimalista con la estetica de un ordenador de pelicula antigua: pantalla negra, vectores verdes
(wireframe poligonal), scanlines y viñeta CRT, el coche protagonista en ambar. El scroll controla la carrera:
bajar = avanzar el tiempo de carrera (48 s) y mover una unica camara que vuela de forma continua, sin cortes
ni capas, entre cinco encuadres. La carrera se simula en JavaScript sobre el modelo 3D del circuito de Monza
y todas las camaras siguen a un solo coche (CAR 01), que adelanta de P6 a P3.

## Ejecutar
Los modulos ES y los .glb necesitan un servidor local (no funciona con doble clic en index.html).
- `python -m http.server 8080` dentro de esta carpeta y abrir http://localhost:8080

## Camaras (de arriba a abajo del scroll)
1. Frontal: delante del coche, mirandolo de frente (portada).
2. Sector: camara fija de pista que gira siguiendo al coche.
3. Cenital: desde arriba (18 m), centrada en el coche. Cada coche vectorial lleva su numero pintado en el techo (CAR 01 = 1, etc.).
4. Dron: persecucion orbitando suavemente.
5. Mapa: el circuito entero; los coches se encogen y se convierten en circulos con su posicion.
La carrera corre sola (reloj propio, sin fin); el scroll solo mueve la camara. En el mapa final se puede hacer clic en
un circulo o en una fila de la clasificacion para elegir el coche al que siguen todas las camaras (al cambiar, la camara
se desliza hasta el nuevo coche). Hay un adelantamiento guionizado cada ~6 s entre coches vecinos (cada coche conserva su carril, el atacante esquiva a un lado), y el CAR 01 sale 6o y va subiendo.
Entre un encuadre y el siguiente la camara se desplaza e interpola (posicion, rotacion y lente). Los botones
CAM 1-5 hacen scroll hasta cada tramo. `?p=0.5` congela la web en ese punto del scroll (0 a 1).

## Estructura
- `index.html`, `css/style.css`, `js/main.js`.
- `assets/`: exportado desde Blender (`circuit.glb`, `cars.glb`, `cars.json` con posicion/rumbo/progreso/colores,
  `track.json` con la linea central, `views.json`, `scene.json`). `director.json` ya no se usa.
- `vendor/`: three.js 0.187 y GSAP 3.15 en local.

## Notas
- Calidad minima (sin sombras ni antialiasing, pixel ratio 1). `?q=high` sube el pixel ratio.
- Respeta `prefers-reduced-motion` (fotograma fijo) y se pausa con la pestana oculta.
- Textos provisionales basados en la descripcion del equipo.

## Carrera real: WEC 2023, 6 Horas de Monza (modal)

- En la vista final (mapa) aparece el boton "CARRERA REAL · MONZA 2023". Abre un modal (Esc para cerrar).
- Datos: `assets/monza2023.json`, snapshot estatico de OpenWEC (36 coches, 6.390 vueltas con tiempos de vuelta y de sector). Licencia de los datos propietaria (Al Kamel Systems): mantener la web en local hasta tener permiso.
- Coches: circulos numerados (como en el dashboard original), color por clase (HYPERCAR, LMP2, LMGTE Am); el seleccionado en ambar.
- Posiciones: exactas solo al cruzar las lineas de sector; entre lineas se estiman con el perfil de velocidad del circuito digital (modelo escalado, geometria esquematica). Los limites de sector se suponen a partir del reparto mediano de tiempos.
- Capas activables: Mapa, Filtros (clase/escuderia/piloto), Metricas por sector (deltas contra la mediana de vueltas verdes de la clase) y Adelantamientos (inferidos por cambio de orden entre lineas consecutivas, misma clase, sin boxes ni safety car).
- Controles: play/pausa, x1/x10/x60/x300, deslizador, zoom con rueda, arrastrar, clic para elegir coche, seguir coche.
- Codigo: `js/dashboard.js` (carga diferida al abrir; los coches son circulos numericos dibujados en un canvas 2D sobre el mapa).
- Limitacion: los coches 51, 8 y 56 acumulan 40-50 s menos que el tiempo oficial (probables sanciones, sin confirmar), asi que el orden final del replay puede diferir de la clasificacion oficial.
