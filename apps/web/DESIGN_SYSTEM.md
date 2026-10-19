# Sistema de diseño — ValetParking

Contrato para cualquier vista nueva o rediseñada. El objetivo es que el panel
se lea como un solo producto: mismos radios, mismos espacios, mismos tonos.

## Regla 0 — no hay Tailwind

El proyecto **no** usa Tailwind. Todo el CSS es `scoped` + variables CSS de
`src/styles/tokens.css`. Una clase tipo `bg-accent` o `flex items-center` no
existe y se renderiza sin estilo nenhum. Escribir CSS real.

## Tokens (única fuente: `src/styles/tokens.css`)

| Uso | Variable |
| --- | --- |
| Fondo de pagina | `--bg` |
| Superficie de tarjeta/panel | `--surface` |
| Superficie elevada (hover, campos, filas) | `--surface-2` |
| Superficie más alta (inputs, scrollbar) | `--surface-3` |
| Borde | `--border`, `--border-strong` |
| Texto principal / secundario / apagado | `--text`, `--text-2`, `--muted` |
| Marca (acciones primarias) | `--accent`, `--accent-soft`, `--accent-line`, `--on-accent` |
| Semáforo | `--good/soft/line`, `--warn/soft/line`, `--bad/soft/line`, `--info/soft/line` |
| Radios | Esquinas leves (rectangular): `--radius-xs` 4px, `--radius-sm` 6px, `--radius-md` 8px, `--radius-lg` 10px, `--radius-xl` 14px, `--radius-pill` 10px |
| Tipografía | `--sans` (UI), `--mono` (números, placas, IDs, dinero) |

Reglas de uso:

- Todo número que se compare o se lea en tabular va en `var(--mono)`.
- Estados semánticos usan el set `*-soft` de fondo + `*-line` de borde + color
  fuerte. Nunca un color hardcodeado.
- Un valor por defecto y su versión atenuada siempre en pareja
  (`--good` + `--good-soft` + `--good-line`).

## Componentes compartidos (usar, no reimplementar)

```vue
import UiButton from '@/components/ui/Button.vue';
import Card from '@/components/ui/Card.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import StatTile from '@/components/ui/StatTile.vue';
import Icon from '@/components/Icon.vue';
import StatusBadge from '@/components/StatusBadge.vue';
import KpiCard from '@/components/KpiCard.vue';
```

### `UiButton`
Props: `variant` (`primary|secondary|outline|ghost|danger`, default `secondary`),
`size` (`xs|sm|md|lg`, default `md`), `icon` (nombre de icono), `iconPosition`,
`loading`, `disabled`, `fullWidth`, `type`. Emite `click`.

### `Card`
Props: `title`, `hint`, `icon`, `level` (`1` para título de vista, `2` de
sección), `flush` (cuerpo sin padding, para tablas), `class`.
Slots: default (cuerpo), `title`, `actions`, `footer`.

### `EmptyState`
Props: `title`, `hint`, `icon`, `tone` (`neutral|bad|warn|info`), `compact`.
Slot default para la acción siguiente (usar `UiButton`). **Reemplaza cualquier
`<p class="empty">` propio.**

### `StatTile`
Props: `label`, `value`, `icon`, `tone`
(`neutral|good|warn|bad|accent`), `hint`. Para el resumen de turno en cabecera.

### `Icon`
`:name` debe ser una clave del `REGISTRY` en
`src/components/Icon.vue`. Claves válidas (kebab-case):

```
activity anchor arrow-left-right arrow-right-left banknote bell boxes building
calendar calendar-clock camera car check chevron-down chevron-left
chevron-right chevron-up circle-alert circle-check circle-dollar circle-parking
circle-x clipboard-check clipboard clock copy credit-card dollar download
ellipsis external eye eye-off file filter gauge hash id image inbox info key
landmark dashboard loader lock logout mail pin menu package panel-close
panel-open parking phone play plus qr receipt refresh save scan search send
settings shield signature timer trash trending-up warning upload user user-cog
users warehouse wrench x zap
```

Props: `size` (number), `strokeWidth`, `label` (para iconos con significado;
si no, el icono queda `aria-hidden`).

## Ritmo y estructura

- Escala de espacios en 4pt: `0.25 / 0.4 / 0.55 / 0.75 / 0.85 / 1.1rem`.
- Encabezado de vista: `Card` con `level="1"`, y dentro `StatTile` en una
  rejilla para el resumen del turno.
- Rejillas con las clases globales ya existentes: `grid`, `grid-2`, `grid-3`,
  `kpi-grid`. No redefinirlas.
- Tablas con la clase global `table-wrap` + `table`. No reestilizar `<table>`.
- Formularios: clases globales `form`, `form-grid`, `field`, `field__label`,
  `input`. No reestilizar inputs.
- Mensajes: clases globales `banner banner--error|ok|info|warn`.
- Listas de elementos: clase global `item-card`.

## Accesibilidad

- Todo botón que solo tenga icono lleva `aria-label`.
- El objetivo táctil mínimo es 32px de alto; en móvil, 44px.
- El estado no se transmite solo por color: accompany con texto o icono.
- Los `<th>` de tabla siguen el patrón existente (ver `OrdersView.vue`).

## Fuera de alcance

Un agente **solo** edita los archivos que se le asignan. No tocar:

- `src/components/**` (compartidos entre vistas)
- `src/styles/**`
- `src/stores/**`, `src/core/**`, `src/data/**`, `src/lib/**`
- `package.json`, `package-lock.json`
- `src/router/**`, `src/App.vue`

Si una vista necesita algo que no existe, se resuelve con CSS local o con un
componente global existente. Nunca añadir dependencias.