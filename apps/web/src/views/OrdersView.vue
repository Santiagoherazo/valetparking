<script setup lang="ts">
/** Listado de ordenes con busqueda y filtro por estado. */

import { computed, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import Icon from '@/components/Icon.vue';
import StatusBadge from '@/components/StatusBadge.vue';
import UiButton from '@/components/ui/Button.vue';
import Card from '@/components/ui/Card.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import StatTile from '@/components/ui/StatTile.vue';
import { useDataStore } from '@/stores/data';
import { count, dateTime, money, relative } from '@/lib/format';

const store = useDataStore();
const { dataset, range, branchId } = storeToRefs(store);

const search = ref('');
const statusFilter = ref<string>('all');
const page = ref(0);
const PAGE_SIZE = 60;

const STATUSES = ['all', 'COMPLETED', 'IN_PROGRESS', 'PENDING', 'CANCELLED'];

// Al cambiar cualquier filtro se vuelve a la primera pagina: sino quedaba en una
// pagina intermedia de la lista anterior y parecia que "Anterior" no hacia nada.
watch([search, statusFilter, branchId, range], () => {
  page.value = 0;
});

const orders = computed(() =>
  dataset.value.orders
    .filter((o) => o.createdAt >= range.value.from && o.createdAt < range.value.to)
    .filter((o) => !branchId.value || o.branchId === branchId.value)
    .filter((o) => statusFilter.value === 'all' || o.status === statusFilter.value)
    .filter((o) => {
      const term = search.value.trim().toLowerCase();
      if (!term) return true;
      const customer = dataset.value.customers.find((c) => c.id === o.userId);
      const haystack = [
        o.orderNumber,
        customer ? `${customer.name} ${customer.lastName}` : '',
        customer?.documentNumber ?? '',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(term);
    }),
);

const totalPages = computed(() => Math.max(1, Math.ceil(orders.value.length / PAGE_SIZE)));
const currentPage = computed(() => Math.min(page.value, totalPages.value - 1));
const visible = computed(() =>
  orders.value.slice(currentPage.value * PAGE_SIZE, (currentPage.value + 1) * PAGE_SIZE),
);

const customerOf = (userId: string) => dataset.value.customers.find((c) => c.id === userId);
const branchOf = (branch: string) => dataset.value.branches.find((b) => b.id === branch);

function exportCsv(): void {
  const header = ['orden', 'sede', 'cliente', 'documento', 'estado', 'origen', 'subtotal', 'descuento', 'impuesto', 'total', 'creada'];
  const lines = orders.value.map((o) => {
    const customer = customerOf(o.userId);
    return [
      o.orderNumber,
      branchOf(o.branchId)?.code ?? '',
      customer ? `${customer.name} ${customer.lastName}` : '',
      customer?.documentNumber ?? '',
      o.status,
      o.source,
      o.subtotal,
      o.discount,
      o.tax,
      o.total,
      o.createdAt,
    ]
      .map((cell) => `"${String(cell).replace(/"/g, '""')}"`)
      .join(',');
  });

  const csv = [header.join(','), ...lines].join('\n');
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `valetparking-ordenes-${range.value.from.slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}
</script>

<template>
  <section class="stack">
    <Card
      :level="1"
      title="Órdenes"
      icon="receipt"
      :hint="`${store.rangeLabel} · ${store.activeBranch?.name ?? 'Todas las sedes'}`"
    >
      <div class="stat-tiles">
        <StatTile
          label="Órdenes filtradas"
          :value="count(orders.length)"
          icon="receipt"
          tone="accent"
          :hint="store.rangeLabel"
        />
        <StatTile
          label="Completadas"
          :value="count(orders.filter((o) => o.status === 'COMPLETED').length)"
          icon="circle-check"
          tone="good"
        />
        <StatTile
          label="En proceso"
          :value="count(orders.filter((o) => o.status === 'IN_PROGRESS' || o.status === 'PENDING').length)"
          icon="timer"
          tone="warn"
        />
        <StatTile
          label="Canceladas"
          :value="count(orders.filter((o) => o.status === 'CANCELLED').length)"
          icon="circle-x"
          tone="bad"
        />
        <StatTile
          label="Valor total"
          :value="money(orders.reduce((total, o) => total + o.total, 0))"
          icon="dollar"
        />
      </div>
      <template #actions>
        <UiButton icon="download" size="sm" @click="exportCsv">Exportar CSV</UiButton>
      </template>
    </Card>

    <Card :level="2" flush icon="filter" title="Listado" :hint="`${count(orders.length)} órdenes en el filtro`">
      <div class="filters">
        <div class="search">
          <span class="search__icon"><Icon name="search" :size="14" /></span>
          <input
            id="orders-search"
            v-model="search"
            class="input search__input"
            type="search"
            placeholder="Buscar por número, nombre o documento"
            aria-label="Buscar órdenes"
          />
        </div>

        <div class="segmented" role="group" aria-label="Filtrar órdenes por estado">
          <button
            v-for="s in STATUSES"
            :key="s"
            type="button"
            class="segmented__btn"
            :class="{ 'segmented__btn--on': statusFilter === s }"
            :aria-pressed="statusFilter === s"
            @click="statusFilter = s"
          >
            <Icon v-if="statusFilter === s" name="check" :size="13" />
            <span>{{ s === 'all' ? 'Todas' : s.toLowerCase() }}</span>
          </button>
        </div>
      </div>

      <div v-if="visible.length > 0" class="table-wrap orders-scroll">
        <table class="orders-table">
          <thead>
            <tr>
              <th>Número</th>
              <th>Cliente</th>
              <th>Sede</th>
              <th>Estado</th>
              <th>Origen</th>
              <th>Servicios</th>
              <th class="num">Subtotal</th>
              <th class="num">Descuento</th>
              <th class="num">Total</th>
              <th>Creada</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="order in visible" :key="order.id">
              <td>
                <span class="cell-order">
                  <Icon name="receipt" :size="13" />
                  <span class="mono">{{ order.orderNumber }}</span>
                </span>
              </td>
              <td>
                <span class="cell-strong">{{ customerOf(order.userId)?.name }} {{ customerOf(order.userId)?.lastName }}</span>
                <span class="cell-sub mono">{{ customerOf(order.userId)?.documentNumber }}</span>
              </td>
              <td>{{ branchOf(order.branchId)?.code ?? '—' }}</td>
              <td><StatusBadge :status="order.status" /></td>
              <td><span class="cell-source">{{ order.source.toLowerCase() }}</span></td>
              <td>
                <span v-for="item in order.items" :key="item.id" class="chip">
                  {{ dataset.services.find((s) => s.id === item.serviceId)?.code }}<template v-if="item.quantity > 1"> ×{{ item.quantity }}</template>
                </span>
              </td>
              <td class="num">{{ money(order.subtotal) }}</td>
              <td class="num">{{ order.discount > 0 ? `- ${money(order.discount)}` : '—' }}</td>
              <td class="num cell-total">{{ money(order.total) }}</td>
              <td>
                {{ relative(order.createdAt) }}
                <span class="cell-sub mono">{{ dateTime(order.createdAt) }}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <p v-if="visible.length > 0" class="scroll-hint">
        <Icon name="arrow-left-right" :size="13" />
        Tabla ancha: desliza en horizontal para ver todas las columnas.
      </p>

      <div v-else class="empty-pad">
        <EmptyState
          title="Ninguna orden coincide con el filtro"
          hint="Prueba con otro estado, otro rango de fechas o limpia la búsqueda."
          icon="search"
          tone="warn"
        >
          <UiButton icon="refresh" size="sm" variant="primary" @click="search = ''; statusFilter = 'all'">
            Limpiar filtros
          </UiButton>
        </EmptyState>
      </div>
    </Card>

    <nav v-if="totalPages > 1" class="pager" aria-label="Paginación del listado de órdenes">
      <span class="pager__range">
        {{ count(currentPage * PAGE_SIZE + 1) }}–{{ count(Math.min(orders.length, (currentPage + 1) * PAGE_SIZE)) }}
        de {{ count(orders.length) }} órdenes
      </span>
      <span class="pager__nav">
        <UiButton
          variant="outline"
          size="sm"
          icon="chevron-left"
          icon-position="left"
          :disabled="currentPage === 0"
          @click="page -= 1"
        >
          Anterior
        </UiButton>
        <span class="pager__label">Página {{ currentPage + 1 }} de {{ totalPages }}</span>
        <UiButton
          variant="outline"
          size="sm"
          icon="chevron-right"
          icon-position="right"
          :disabled="currentPage >= totalPages - 1"
          @click="page += 1"
        >
          Siguiente
        </UiButton>
      </span>
    </nav>
  </section>
</template>

<style scoped>
.stack {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}

.stat-tiles {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(178px, 1fr));
  gap: 0.7rem;
}

/* ------------------------------- Filtros ------------------------------- */

.filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.6rem;
  padding: 0.9rem 1.05rem 0;
}

.search {
  position: relative;
  display: flex;
  align-items: center;
  flex: 1 1 260px;
  min-width: 0;
}

.search__icon {
  position: absolute;
  left: 0.55rem;
  display: flex;
  color: var(--muted);
  pointer-events: none;
}

/* El icono va dentro del campo: el texto no puede pisarlo. */
.search__input {
  padding-left: 1.85rem;
  height: 2.2rem;
}

.search__input::-webkit-search-cancel-button {
  filter: invert(0.6);
}

.segmented {
  display: flex;
  flex-wrap: wrap;
  gap: 0.2rem;
  padding: 0.22rem;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}

.segmented__btn {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  min-height: 2rem;
  padding: 0 0.6rem;
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  color: var(--text-2);
  font-family: inherit;
  font-size: 0.74rem;
  text-transform: capitalize;
  cursor: pointer;
  transition:
    background-color 0.15s ease,
    color 0.15s ease;
}

.segmented__btn:hover {
  background: var(--surface-3);
  color: var(--text);
}

.segmented__btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

/* Activo = relleno + peso + check, no solo un cambio de tono. */
.segmented__btn--on {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--on-accent);
  font-weight: 600;
}

/* -------------------------------- Tabla -------------------------------- */

.orders-scroll {
  margin: 0 1.05rem;
}

/* Ancho minimo para que el scroll horizontal sea el recurso y no un corte. */
.orders-table {
  min-width: 1060px;
}

.scroll-hint {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  padding: 0.5rem 1.05rem 1rem;
  font-size: 0.68rem;
  color: var(--muted);
}

.empty-pad {
  padding: 0.95rem 1.05rem 1.05rem;
}

.cell-order {
  display: inline-flex;
  align-items: center;
  gap: 0.32rem;
  color: var(--text);
}

.cell-order .mono {
  font-weight: 500;
}

.cell-source {
  font-size: 0.7rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--text-2);
}

.cell-strong {
  color: var(--text);
  font-weight: 500;
}

.cell-sub {
  display: block;
  font-size: 0.66rem;
  color: var(--muted);
}

.cell-total {
  color: var(--text);
  font-weight: 600;
}

.chip {
  display: inline-block;
  background: var(--surface-3);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 0.05rem 0.32rem;
  margin: 0.05rem 0.14rem 0.05rem 0;
  font-size: 0.66rem;
  font-family: var(--mono);
  color: var(--text-2);
}

/* ------------------------------- Paginacion ------------------------------ */

.pager {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.6rem;
}

.pager__nav {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.pager__range {
  font-family: var(--mono);
  font-size: 0.72rem;
  color: var(--muted);
}

.pager__label {
  font-family: var(--mono);
  font-size: 0.76rem;
  color: var(--muted);
  white-space: nowrap;
}

@media (max-width: 640px) {
  .pager__range {
    width: 100%;
  }
}
</style>