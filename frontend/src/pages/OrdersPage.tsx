import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router-dom'
import { DndContext, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, arrayMove, rectSortingStrategy, useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  fetchOrders,
  fetchOrderStats,
  reorderOrders,
  type Order,
  type OrderListResponse,
  type OrderSortBy,
  type OrderSortOrder,
  type OrderStatus,
} from '../api/orders'
import { fetchClients } from '../api/clients'
import { fetchStaff } from '../api/users'
import CreateOrderModal from '../components/CreateOrderModal'
import { useAuth } from '../contexts/AuthContext'
import { SkeletonCardGrid } from '../components/Skeleton'
import ErrorState from '../components/ErrorState'
import Tag, { type TagColor } from '../components/Tag'
import PageHeader from '../components/PageHeader'
import SearchInput from '../components/SearchInput'
import StatCard from '../components/StatCard'
import { useToast } from '../components/Toast'
import { Calendar, User, Plus } from 'lucide-react'

const SORT_OPTIONS = [
  { value: 'created_at:desc', label: 'Дата ↓ (новые)' },
  { value: 'created_at:asc', label: 'Дата ↑ (старые)' },
  { value: 'number:asc', label: 'Номер ↑ (А–Я)' },
  { value: 'number:desc', label: 'Номер ↓ (Я–А)' },
  { value: 'manual:asc', label: 'Вручную (перетаскивание)' },
]

const SORT_STORAGE_KEY = 'ibra_orders_sort'
const ORDERS_LIST_URL_KEY = 'ibra_orders_list_params'

type SortState = { sortBy: OrderSortBy; sortOrder: OrderSortOrder }

const DEFAULT_SORT: SortState = { sortBy: 'created_at', sortOrder: 'desc' }

/** Выбранная сортировка живёт в localStorage — переживает перезагрузку страницы. */
function readSortFromStorage(): SortState {
  try {
    const raw = localStorage.getItem(SORT_STORAGE_KEY)
    if (!raw) return DEFAULT_SORT
    const parsed = JSON.parse(raw) as SortState
    if (
      (parsed.sortBy === 'created_at' || parsed.sortBy === 'number' || parsed.sortBy === 'manual') &&
      (parsed.sortOrder === 'asc' || parsed.sortOrder === 'desc')
    ) {
      return parsed
    }
  } catch {
    /* повреждённое значение — берём порядок по умолчанию */
  }
  return DEFAULT_SORT
}

const CURRENCY_SYMBOL: Record<string, string> = { RUB: '₽', USD: '$', CNY: '¥', EUR: '€' }

function formatProfitMonth(profitMonth: Record<string, string>): string {
  const entries = Object.entries(profitMonth)
  if (entries.length === 0) return '—'
  const [currency, amount] = entries.reduce((max, cur) => (parseFloat(cur[1]) > parseFloat(max[1]) ? cur : max))
  const symbol = CURRENCY_SYMBOL[currency] ?? currency
  return `${parseFloat(amount).toLocaleString('ru-RU', { maximumFractionDigits: 0 })} ${symbol}`
}

function StatsRow() {
  const { data: stats } = useQuery({ queryKey: ['orders', 'stats'], queryFn: fetchOrderStats })
  if (!stats) return null

  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6">
      <StatCard
        label="Всего заказов"
        value={String(stats.total_count)}
        delta={stats.total_count_delta_month > 0 ? `+${stats.total_count_delta_month} за месяц` : undefined}
        tone="positive"
      />
      <StatCard
        label="В работе"
        value={String(stats.in_progress_count)}
        delta={stats.waiting_payment_count > 0 ? `${stats.waiting_payment_count} ждут оплаты` : undefined}
        tone="warning"
      />
      <StatCard
        label="Завершено"
        value={String(stats.completed_count)}
        delta={stats.completed_pct_month != null ? `${stats.completed_pct_month}% за месяц` : undefined}
        tone="positive"
      />
      <StatCard
        label="Прибыль за месяц"
        value={formatProfitMonth(stats.profit_month)}
        delta={stats.profit_month_delta_pct != null ? `${stats.profit_month_delta_pct > 0 ? '+' : ''}${stats.profit_month_delta_pct}%` : undefined}
        tone={stats.profit_month_delta_pct != null && stats.profit_month_delta_pct < 0 ? 'neutral' : 'positive'}
      />
    </div>
  )
}

const STATUS_CHIPS: { key: OrderStatus | 'all'; label: string }[] = [
  { key: 'in_progress', label: 'В работе' },
  { key: 'completed', label: 'Завершённые' },
  { key: 'all', label: 'Все' },
]

const STATUS_BADGE: Record<OrderStatus, { label: string; color: TagColor }> = {
  in_progress: { label: 'В работе', color: 'green' },
  completed: { label: 'Завершён', color: 'blue' },
  cancelled: { label: 'Отменён', color: 'red' },
}

type CalculatedFilter = 'all' | 'calculated' | 'not_calculated'

const CALCULATED_OPTIONS: { value: CalculatedFilter; label: string }[] = [
  { value: 'all', label: 'Расчёт: все' },
  { value: 'calculated', label: 'Рассчитанные' },
  { value: 'not_calculated', label: 'Не рассчитанные' },
]

const selectStyle: CSSProperties = {
  height: 32,
  background: 'var(--color-surface)',
  border: '1px solid var(--color-border)',
  borderRadius: 'var(--radius)',
  color: 'var(--color-text)',
}

function SegmentedFilter({
  options,
  value,
  onChange,
}: {
  options: { key: OrderStatus | 'all'; label: string }[]
  value: OrderStatus | 'all'
  onChange: (v: OrderStatus | 'all') => void
}) {
  return (
    <div className="inline-flex">
      {options.map((opt, i) => {
        const active = opt.key === value
        const first = i === 0
        const last = i === options.length - 1
        return (
          <button
            key={opt.key}
            onClick={() => onChange(opt.key)}
            className="text-sm cursor-pointer transition-colors px-[15px]"
            style={{
              height: 32,
              background: active ? 'var(--color-primary)' : 'var(--color-surface)',
              color: active ? '#fff' : 'var(--color-text)',
              border: `1px solid ${active ? 'var(--color-primary)' : 'var(--color-border)'}`,
              marginLeft: first ? 0 : -1,
              borderRadius: first ? 'var(--radius) 0 0 var(--radius)' : last ? '0 var(--radius) var(--radius) 0' : 0,
              position: 'relative',
              zIndex: active ? 1 : 0,
            }}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}

function PaymentProgress({ order }: { order: Order }) {
  if (order.requested_amount == null) {
    return <div className="text-xs" style={{ color: 'var(--color-faint)' }}>ждёт счёт</div>
  }

  const requested = parseFloat(order.requested_amount)
  const paid = parseFloat(order.paid_amount ?? '0')
  const progress = requested > 0 ? Math.min(100, (paid / requested) * 100) : 0

  if (paid >= requested) {
    // Every invoice is settled, yet a product may never have been invoiced at all.
    if (order.unpaid_products > 0) {
      return (
        <div className="text-xs font-medium" style={{ color: 'var(--color-warning)' }}>
          Счета оплачены · товаров без оплаты: {order.unpaid_products}
        </div>
      )
    }
    return <div className="text-xs font-medium" style={{ color: 'var(--color-success)' }}>Оплачено полностью</div>
  }

  const remaining = (requested - paid).toLocaleString('ru-RU', { maximumFractionDigits: 2 })

  return (
    <div className="flex flex-col gap-1.5">
      <div className="rounded-full overflow-hidden" style={{ height: 6, background: 'var(--color-track)' }}>
        <div style={{ width: `${progress}%`, height: '100%', background: 'var(--color-primary)' }} />
      </div>
      <div className="text-xs" style={{ color: 'var(--color-muted)' }}>
        Оплачено {Math.round(progress)}%
        {/* Amounts are in the requests' currency; with requests in several currencies the remainder has no single unit. */}
        {order.payment_currency && ` · остаток ${remaining} ${order.payment_currency}`}
      </div>
    </div>
  )
}

function OrderCard({ order }: { order: Order }) {
  const badge = STATUS_BADGE[order.status]
  const date = new Date(order.created_at).toLocaleDateString('ru-RU', { day: '2-digit', month: 'short' })

  return (
    // h-full + grid-auto-rows: 1fr у сетки => все карточки одной высоты
    // независимо от длины описания и вида блока оплаты.
    // Настоящая ссылка: правая кнопка даёт «Открыть в новой вкладке», работают Ctrl/средняя кнопка.
    <Link
      to={`/orders/${order.id}`}
      draggable={false}
      className="rounded-[10px] p-4 flex flex-col gap-3 transition-transform cursor-pointer h-full no-underline"
      style={{ color: 'inherit', background: 'var(--color-surface)', border: '1px solid var(--color-card-border)', boxShadow: 'var(--shadow-card)' }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-base font-extrabold truncate" style={{ color: 'var(--color-primary)' }}>{order.number}</span>
        <span className="flex items-center gap-1.5 flex-shrink-0">
          {order.is_calculated && <Tag color="green">Рассчитан</Tag>}
          <Tag color={badge.color}>{badge.label}</Tag>
        </span>
      </div>
      <div className="text-sm font-bold line-clamp-2" style={{ color: 'var(--color-text)' }}>{order.client_name}</div>
      <div className="flex items-center gap-2 text-xs flex-wrap" style={{ color: 'var(--color-muted)' }}>
        <span className="flex items-center gap-1"><Calendar size={12} /> {date}</span>
        <span>·</span>
        <span className="flex items-center gap-1"><User size={12} /> {order.manager_name}</span>
        <span>·</span>
        <span>{order.currency}</span>
      </div>
      {order.details && (
        <>
          <div style={{ height: 1, background: 'var(--color-border)' }} />
          <div className="text-xs line-clamp-2" style={{ color: 'var(--color-muted)' }}>{order.details}</div>
        </>
      )}
      {/* Блок оплаты прижат к низу, слот фиксированной высоты — разделители
          и суммы стоят на одной линии во всех карточках. */}
      <div className="mt-auto flex flex-col gap-3">
        <div style={{ height: 1, background: 'var(--color-border)' }} />
        <div className="flex flex-col justify-end" style={{ minHeight: 28 }}>
          <PaymentProgress order={order} />
        </div>
      </div>
    </Link>
  )
}

/** Карточка заказа с перетаскиванием (активация — удержание ~0.5 с). */
function SortableOrderCard({ order }: { order: Order }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: order.id })
  // После перетаскивания браузер всё равно шлёт click — он открыл бы заказ.
  const draggedRef = useRef(false)

  useEffect(() => {
    if (isDragging) draggedRef.current = true
  }, [isDragging])

  const style: CSSProperties = {
    transform: isDragging ? `${CSS.Transform.toString(transform)} scale(1.03)` : CSS.Transform.toString(transform),
    transition,
    touchAction: 'manipulation',
    cursor: 'grab',
    height: '100%',
    ...(isDragging ? { opacity: 0.6, zIndex: 999, position: 'relative' } : {}),
  }

  return (
    <div
      ref={setNodeRef}
      style={style}
      {...attributes}
      {...listeners}
      onPointerDownCapture={() => { draggedRef.current = false }}
      onClickCapture={(e) => {
        if (draggedRef.current) {
          draggedRef.current = false
          e.preventDefault()
          e.stopPropagation()
        }
      }}
    >
      <OrderCard order={order} />
    </div>
  )
}

export default function OrdersPage() {
  // Фильтры и страница живут в адресной строке: «Назад» из заказа и открытие
  // в новой вкладке возвращают тот же список, а не сбрасывают его.
  const [params, setParams] = useSearchParams()
  const rawStatus = params.get('status')
  const statusFilter: OrderStatus | 'all' =
    rawStatus && STATUS_CHIPS.some((c) => c.key === rawStatus) ? (rawStatus as OrderStatus | 'all') : 'in_progress'
  const clientId = Number(params.get('client')) || undefined
  const managerId = Number(params.get('manager')) || undefined
  const rawCalc = params.get('calc')
  const calculatedFilter: CalculatedFilter = CALCULATED_OPTIONS.some((o) => o.value === rawCalc) ? (rawCalc as CalculatedFilter) : 'all'
  const search = params.get('q') ?? ''
  const page = Math.max(1, Number(params.get('page')) || 1)

  /** Меняет один параметр списка; любое изменение фильтра возвращает на 1-ю страницу. */
  function setParam(key: string, value: string | undefined, keepPage = false) {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        if (value) next.set(key, value)
        else next.delete(key)
        if (!keepPage) next.delete('page')
        return next
      },
      { replace: true },
    )
  }
  const setPage = (fn: (p: number) => number) => setParam('page', String(fn(page)), true)

  // Запоминаем адрес списка — кнопка «← Назад к заказам» в заказе вернёт к нему.
  useEffect(() => {
    sessionStorage.setItem(ORDERS_LIST_URL_KEY, params.toString())
  }, [params])

  const [showCreate, setShowCreate] = useState(false)
  const [sort, setSort] = useState<SortState>(readSortFromStorage)
  const pageSize = 12
  const { user } = useAuth()
  const canCreate = user?.role !== 'observer'
  // A manager only ever sees their own orders, so the worker filter is for those who see everyone's.
  const canFilterByManager = user?.role === 'admin' || user?.role === 'observer'
  const queryClient = useQueryClient()
  const showToast = useToast()

  const { data: clients } = useQuery({ queryKey: ['clients'], queryFn: fetchClients })
  const { data: staff } = useQuery({ queryKey: ['users', 'staff'], queryFn: fetchStaff, enabled: canFilterByManager })

  const queryKey = ['orders', statusFilter, clientId, managerId, calculatedFilter, search, page, sort.sortBy, sort.sortOrder]

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey,
    queryFn: () =>
      fetchOrders({
        status: statusFilter === 'all' ? undefined : statusFilter,
        client_id: clientId,
        manager_id: canFilterByManager ? managerId : undefined,
        is_calculated: calculatedFilter === 'all' ? undefined : calculatedFilter === 'calculated',
        search: search || undefined,
        sort_by: sort.sortBy,
        sort_order: sort.sortOrder,
        page,
        page_size: pageSize,
      }),
  })

  const totalPages = data ? Math.max(1, Math.ceil(data.total / pageSize)) : 1

  // Перетаскивание — только в режиме «Вручную». Карточка открывается по клику,
  // поэтому drag начинается после удержания ~0.5 с, а не с первого движения.
  const isManual = sort.sortBy === 'manual'
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { delay: 500, tolerance: 8 } }))

  function selectStatus(key: OrderStatus | 'all') {
    setParam('status', key === 'in_progress' ? undefined : key)
  }

  function selectSearch(v: string) {
    setParam('q', v || undefined)
  }

  function selectSort(value: string) {
    const [sortBy, sortOrder] = value.split(':') as [OrderSortBy, OrderSortOrder]
    const next = { sortBy, sortOrder }
    setSort(next)
    localStorage.setItem(SORT_STORAGE_KEY, JSON.stringify(next))
    setParam('page', undefined)
  }

  async function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event
    if (!over || active.id === over.id) return

    const current = data?.items ?? []
    const oldIndex = current.findIndex((o) => o.id === active.id)
    const newIndex = current.findIndex((o) => o.id === over.id)
    if (oldIndex === -1 || newIndex === -1) return

    const previous = data
    const next = arrayMove(current, oldIndex, newIndex)
    // Оптимистично показываем новый порядок, при ошибке откатываем.
    queryClient.setQueryData<OrderListResponse>(queryKey, (old) => (old ? { ...old, items: next } : old))

    try {
      await reorderOrders(next.map((o) => o.id))
      queryClient.invalidateQueries({ queryKey: ['orders'] })
    } catch (err) {
      queryClient.setQueryData(queryKey, previous)
      showToast(err instanceof Error ? err.message : 'Не удалось изменить порядок заказов', 'error')
    }
  }

  return (
    <div className="p-4 sm:p-6">
      <PageHeader title="Заказы" subtitle="Управление заказами клиентов">
        <SearchInput value={search} onChange={selectSearch} placeholder="Поиск по номеру, клиенту..." className="flex-1 sm:flex-initial sm:w-64" />
        {canCreate && (
          <button
            onClick={() => setShowCreate(true)}
            className="flex items-center gap-1.5 text-sm cursor-pointer flex-shrink-0"
            style={{ height: 36, padding: '0 15px', background: 'var(--color-primary)', borderRadius: 'var(--radius)', color: '#fff' }}
          >
            <Plus size={15} /> Создать заказ
          </button>
        )}
      </PageHeader>

      <StatsRow />

      {showCreate && <CreateOrderModal onClose={() => setShowCreate(false)} />}

      <div className="flex items-center gap-3 mb-5 flex-wrap">
        <SegmentedFilter options={STATUS_CHIPS} value={statusFilter} onChange={selectStatus} />

        <select
          value={clientId ?? ''}
          onChange={(e) => setParam('client', e.target.value || undefined)}
          aria-label="Фильтр по клиенту"
          className="text-sm outline-none px-3 w-full sm:w-auto"
          style={selectStyle}
        >
          <option value="">Клиент: все</option>
          {clients?.map((c) => (
            <option key={c.id} value={c.id}>{c.code} — {c.full_name}</option>
          ))}
        </select>

        {canFilterByManager && (
          <select
            value={managerId ?? ''}
            onChange={(e) => setParam('manager', e.target.value || undefined)}
            aria-label="Фильтр по работнику"
            className="text-sm outline-none px-3 w-full sm:w-auto"
            style={selectStyle}
          >
            <option value="">Работник: все</option>
            {staff?.map((u) => (
              <option key={u.id} value={u.id}>
                {u.full_name || u.login}
                {u.is_active ? '' : ' (неактивен)'}
              </option>
            ))}
          </select>
        )}

        <select
          value={calculatedFilter}
          onChange={(e) => setParam('calc', e.target.value === 'all' ? undefined : e.target.value)}
          aria-label="Фильтр по расчёту"
          className="text-sm outline-none px-3 w-full sm:w-auto"
          style={selectStyle}
        >
          {CALCULATED_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>{opt.label}</option>
          ))}
        </select>

        <select
          value={`${sort.sortBy}:${sort.sortOrder}`}
          onChange={(e) => selectSort(e.target.value)}
          aria-label="Сортировка заказов"
          className="text-sm outline-none px-3 w-full sm:w-auto"
          style={selectStyle}
        >
          {SORT_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>{opt.label}</option>
          ))}
        </select>

        {data && (
          <span className="ml-auto text-xs" style={{ color: 'var(--color-muted)' }}>
            Показано {data.items.length} из {data.total}
          </span>
        )}
      </div>

      {isLoading ? (
        <SkeletonCardGrid />
      ) : isError ? (
        <ErrorState message="Не удалось загрузить заказы" onRetry={() => refetch()} />
      ) : !data || data.items.length === 0 ? (
        <div
          className="rounded-[10px] p-12 text-center"
          style={{ background: 'var(--color-surface)', border: '1px dashed var(--color-border)', color: 'var(--color-muted)' }}
        >
          Заказов не найдено
        </div>
      ) : isManual ? (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <SortableContext items={data.items.map((o) => o.id)} strategy={rectSortingStrategy}>
            <div
              className="grid gap-4"
              style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gridAutoRows: '1fr' }}
            >
              {data.items.map((order) => (
                <SortableOrderCard key={order.id} order={order} />
              ))}
            </div>
          </SortableContext>
        </DndContext>
      ) : (
        <div
          className="grid gap-4"
          style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gridAutoRows: '1fr' }}
        >
          {data.items.map((order) => (
            <OrderCard key={order.id} order={order} />
          ))}
        </div>
      )}

      {totalPages > 1 && (
        <div className="flex items-center justify-center gap-2 mt-6">
          <button
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            disabled={page <= 1}
            className="text-sm cursor-pointer disabled:opacity-40"
            style={{
              width: 32,
              height: 32,
              background: 'var(--color-surface)',
              border: '1px solid var(--color-border)',
              borderRadius: 'var(--radius)',
              color: 'var(--color-text)',
            }}
          >
            ‹
          </button>
          <span className="text-sm" style={{ color: 'var(--color-muted)' }}>
            {page} / {totalPages}
          </span>
          <button
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            disabled={page >= totalPages}
            className="text-sm cursor-pointer disabled:opacity-40"
            style={{
              width: 32,
              height: 32,
              background: 'var(--color-surface)',
              border: '1px solid var(--color-border)',
              borderRadius: 'var(--radius)',
              color: 'var(--color-text)',
            }}
          >
            ›
          </button>
        </div>
      )}
    </div>
  )
}
