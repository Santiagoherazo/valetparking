<script setup lang="ts">
/**
 * Iconografia del producto.
 *
 * El set se importa de forma explicita (no `import * as icons`) para que el
 * bundler solo empake los iconos realmente usados: un namespace importaria los
 * ~1600 iconos de la libreria en cada chunk.
 *
 * `IconName` es la uncion de tipos del mapa, asi que un nombre mal escrito
 * falla en `vue-tsc` en vez de renderizar un hueco.
 */
import { computed } from 'vue';
import {
  Activity,
  Anchor,
  ArrowLeftRight,
  ArrowRightLeft,
  Banknote,
  Bell,
  Boxes,
  Building,
  CalendarClock,
  CalendarDays,
  Camera,
  Car,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleAlert,
  CircleCheck,
  CircleDollarSign,
  CircleParking,
  CircleX,
  ClipboardCheck,
  ClipboardList,
  Clock,
  Copy,
  CreditCard,
  Download,
  Ellipsis,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  Gauge,
  HandCoins,
  Hash,
  IdCard,
  Image,
  Inbox,
  Info,
  KeyRound,
  Landmark,
  LayoutDashboard,
  ListFilter,
  Loader,
  Lock,
  LogOut,
  Mail,
  MapPin,
  Menu,
  Monitor,
  Moon,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Phone,
  Play,
  Plus,
  QrCode,
  Receipt,
  RefreshCw,
  Save,
  ScanLine,
  Search,
  Send,
  Settings,
  ShieldCheck,
  Signature,
  Sun,
  SquareParking,
  Timer,
  Trash,
  TrendingUp,
  TriangleAlert,
  Undo2,
  Upload,
  User,
  UserCog,
  Users,
  Warehouse,
  Wrench,
  X,
  Zap,
  type LucideIcon,
} from '@lucide/vue';

const REGISTRY = {
  activity: Activity,
  anchor: Anchor,
  'arrow-left-right': ArrowLeftRight,
  'arrow-right-left': ArrowRightLeft,
  banknote: Banknote,
  bell: Bell,
  boxes: Boxes,
  building: Building,
  calendar: CalendarDays,
  'calendar-clock': CalendarClock,
  camera: Camera,
  car: Car,
  check: Check,
  'chevron-down': ChevronDown,
  'chevron-left': ChevronLeft,
  'chevron-right': ChevronRight,
  'chevron-up': ChevronUp,
  'circle-alert': CircleAlert,
  'circle-check': CircleCheck,
  'circle-dollar': CircleDollarSign,
  'circle-parking': CircleParking,
  'circle-x': CircleX,
  'clipboard-check': ClipboardCheck,
  clipboard: ClipboardList,
  clock: Clock,
  copy: Copy,
  'credit-card': CreditCard,
  dollar: HandCoins,
  download: Download,
  ellipsis: Ellipsis,
  external: ExternalLink,
  eye: Eye,
  'eye-off': EyeOff,
  file: FileText,
  filter: ListFilter,
  gauge: Gauge,
  hash: Hash,
  id: IdCard,
  image: Image,
  inbox: Inbox,
  info: Info,
  key: KeyRound,
  landmark: Landmark,
  dashboard: LayoutDashboard,
  loader: Loader,
  lock: Lock,
  logout: LogOut,
  mail: Mail,
  pin: MapPin,
  menu: Menu,
  package: Package,
  'panel-close': PanelLeftClose,
  'panel-open': PanelLeftOpen,
  parking: SquareParking,
  phone: Phone,
  play: Play,
  plus: Plus,
  qr: QrCode,
  receipt: Receipt,
  refresh: RefreshCw,
  save: Save,
  scan: ScanLine,
  search: Search,
  send: Send,
  settings: Settings,
  sun: Sun,
  moon: Moon,
  monitor: Monitor,
  shield: ShieldCheck,
  signature: Signature,
  timer: Timer,
  trash: Trash,
  'trending-up': TrendingUp,
  undo: Undo2,
  warning: TriangleAlert,
  upload: Upload,
  user: User,
  'user-cog': UserCog,
  users: Users,
  warehouse: Warehouse,
  wrench: Wrench,
  x: X,
  zap: Zap,
} satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof REGISTRY;

const props = withDefaults(
  defineProps<{
    name: IconName;
    size?: number | string;
    strokeWidth?: number;
    label?: string;
  }>(),
  { size: 18, strokeWidth: 2, label: undefined },
);

/** `size` acepta string para ergonomicidad ("1.25rem"), pero lucide pide number. */
const px = computed(() => {
  const raw = typeof props.size === 'number' ? props.size : Number.parseFloat(props.size);
  return Number.isFinite(raw) && raw > 0 ? raw : 18;
});
</script>

<template>
  <component
    :is="REGISTRY[props.name]"
    :size="px"
    :stroke-width="props.strokeWidth"
    :aria-hidden="props.label ? undefined : 'true'"
    :aria-label="props.label"
    :role="props.label ? 'img' : undefined"
    class="icon"
  />
</template>

<style scoped>
.icon {
  display: block;
  flex: none;
}
</style>