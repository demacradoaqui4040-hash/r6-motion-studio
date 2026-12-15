# R6 Motion Studio

Editor 3D de animaciones para personajes **Roblox R6** con rutas 3D editables en vivo, Rig Inteligente, editor de curvas Bézier, organizador por proyectos y carpetas, exportación directa a `.rbxmx` / `.luau` e importación de `.blend` y Moon Animator (`.moonanim.json`).

## Requisitos

- **Node.js 20+** (incluye `npm`)
- *Opcional:* Blender 4.2+ / 5.x para importar archivos `.blend` directamente

## Instalación y arranque rápido

```bash
npm install
npm run dev
```

Luego abrí `http://localhost:5173` en tu navegador. En una instalación limpia se crea un proyecto inicial vacío (`Mi Proyecto`) con un clip base para empezar a animar al instante.

En **Windows**, también podés hacer doble clic en `Abrir_Anim_Studio.bat` después de correr `npm install`.

## Comandos útiles

| Comando | Qué hace |
| --- | --- |
| `npm run dev` | Levanta el servidor local (`4177`) y el editor web (`5173`) con sincronización en vivo |
| `npm run build` | Compila TypeScript (`tsconfig.app.json` + `tsconfig.node.json`) y genera `dist/` |
| `npm test` | Ejecuta la suite de tests unitarios |

## Trabajo en equipo sin mezclar clips personales

- Las carpetas `projects/`, `clips/` y `exports/` están **ignoradas en Git** (`.gitignore`) para que cada persona conserve sus propias animaciones y proyectos locales sin ensuciar el repositorio.
- Para compartir un proyecto completo o una animación puntual con el equipo, usá **Proyecto → Guardar (`.r6proj.json`)** / **Guardar Clip (`.moonanim.json`)**, o exportá directo a `.rbxmx` / `.luau` desde **Exportar**.
- Antes de traer actualizaciones de la herramienta, corré `git pull --rebase` (tus proyectos locales en `projects/` no se tocan).
