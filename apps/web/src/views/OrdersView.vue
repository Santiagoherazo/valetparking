<script setup lang="ts">
/** Listado de ordenes con busqueda y filtro por estado. */

import { computed, ref } from 'vue';
import { storeToRefs } from 'pinia';
import StatusBadge from '@/components/StatusBadge.vue';
import { useDataStore } from '@/stores/data';
import { count, dateTime, money, relative } from '@/lib/format';

const store = useDataStore();
const { dataset, range, branchId } = storeToRefs(store);

const search = ref('');
const statusFilter = ref<string>('all');
const page = ref(0);
const PAGE_SIZE = 60;

const STATUSES = ['all', 'COMPLETED', 'IN_PROGRESS', 'PENDING', 'CANCELLED'];

const orders = computed(() =>
  dataset.value.orders
    .filter((o) => o.createdAt >= range.value.from && o.createdAt < range.value.to)
    .filter((o) => !branchId.value || o.branchId === branchId.value)
    .filter((o) => statusFilter.value === 'all' || o.status === statusFilter.value)
    .filter((o) => {
      const term = search.value.trim().toLowerCase();
      if (!term) return true;
      const customer = dataset.value.users.find((u) => u.id === o.userId);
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

const customerOf = (userId: string) => dataset.value.users.find((u) => u.id === userId);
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
    <article class="card">
      <header class="card__head">
        <h2>{{ count(orders.length) }} ordenes</h2>
        <span class="card__hint">{{ store.rangeLabel }} · {{ store.activeBranch?.name ?? 'Todas las sedes' }}</span>
      </header>

      <div class="toolbar">
        <input
          v-model="search"
          class="toolbar__input"
          type="search"
          placeholder="Buscar por numero, nombre o documento"
          aria-label="Buscar ordenes"
        />

        <div class="toolbar__segmented">
          <button
            v-for="s in STATUSES"
            :key="s"
            type="button"
            class="toolbar__segment"
            :class="{ 'toolbar__segment--active': statusFilter === s }"
            @click="statusFilter = s"
          >
            {{ s === 'all' ? 'Todas' : s.toLowerCase() }}
          </button>
        </div>

        <button type="button" class="toolbar__btn" @click="exportCsv">Exportar CSV</button>
      </div>
    </article>

    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Numero</th>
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
            <td class="mono">{{ order.orderNumber }}</td>
            <td>
              <span class="cell-strong">{{ customerOf(order.userId)?.name }} {{ customerOf(order.userId)?.lastName }}</span>
              <span class="cell-sub mono">{{ customerOf(order.userId)?.documentNumber }}</span>
            </td>
            <td>{{ branchOf(order.branchId)?.code ?? '—' }}</td>
            <td><StatusBadge :status="order.status" /></td>
            <td>{{ order.source.toLowerCase() }}</td>
            <td>
              <span v-for="item in order.items" :key="item.id" class="chip">
                {{ dataset.services.find((s) => s.id === item.serviceId)?.code }}<template v-if="item.quantity > 1"> ×{{ item.quantity }}</template>
              </span>
            </td>
            <td class="num">{{ money(order.subtotal) }}</td>
            <td class="num">{{ order.discount > 0 ? `- ${money(order.discount)}` : '—' }}</td>
            <td class="num cell-strong">{{ money(order.total) }}</td>
            <td :title="dateTime(order.createdAt)">{{ relative(order.createdAt) }}</td>
          </tr>
        </tbody>
      </table>

      <p v-if="visible.length === 0" class="empty">Ninguna orden coincide con el filtro.</p>
    </div>

    <nav v-if="totalPages > 1" class="pager">
      <button type="button" class="toolbar__btn" :disabled="currentPage === 0" @click="page -= 1">Anterior</button>
      <span class="pager__label">Pagina {{ currentPage + 1 }} de {{ totalPages }}</span>
      <button type="button" class="toolbar__btn" :disabled="currentPage >= totalPages - 1" @click="page += 1">Siguiente</button>
    </nav>
  </section>
</template>

<style scoped>
.stack {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}

.toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.6rem;
}

.toolbar__input {
  flex: 1 1 260px;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: 6px;
  color: var(--text);
  padding: 0.42rem 0.6rem;
  font-size: 0.82rem;
  font-family: inherit;
}

.toolbar__input:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.toolbar__segmented {
  display: flex;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: 6px;
  overflow: hidden;
}

.toolbar__segment {
  border: 0;
  background: transparent;
  color: var(--text-2);
  font-family: inherit;
  font-size: 0.74rem;
  padding: 0.42rem 0.6rem;
  cursor: pointer;
  border-right: 1px solid var(--border);
  text-transform: capitalize;
}

.toolbar__segment:last-child {
  border-right: 0;
}

.toolbar__segment--active {
  background: var(--accent);
  color: var(--on-accent);
  font-weight: 600;
}

.toolbar__btn {
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: 6px;
  color: var(--text);
  font-size: 0.76rem;
  padding: 0.42rem 0.7rem;
  cursor: pointer;
}

.toolbar__btn:hover:not(:disabled) {
  background: var(--surface-3);
}

.toolbar__btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.cell-strong {
  color: var(--text);
  font-weight: 500;
}

.cell-sub {
  display: block;
  font-size: 0.68rem;
  color: var(--muted);
}

.chip {
  display: inline-block;
  background: var(--surface-3);
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 0.05rem 0.32rem;
  margin: 0.05rem 0.14rem 0.05rem 0;
  font-size: 0.66rem;
  font-family: var(--mono);
  color: var(--text-2);
}

.pager {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.9rem;
}

.pager__label {
  font-size: 0.78rem;
  color: var(--muted);
  font-family: var(--mono);
}
</style>