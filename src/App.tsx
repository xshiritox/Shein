import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowRight,
  Bell,
  ChevronDown,
  Check,
  ClipboardCheck,
  Clock3,
  Compass,
  CreditCard,
  MapPin,
  Menu,
  Package,
  Plus,
  Search,
  ShieldCheck,
  Settings,
  Truck,
  Users,
  X,
} from 'lucide-react'
import type { User } from '@supabase/supabase-js'
import { phoneToAuthEmail, supabase } from './supabase'
import './App.css'

type PackageStatus =
  | 'Pendiente de aprobación'
  | 'Pendiente de compra'
  | 'Comprado'
  | 'En tránsito'
  | 'Recibido en Cuba'
  | 'En traslado'
  | 'Disponible para recoger'
  | 'Entregado'
  | 'Devuelto'

type PackageItem = {
  id: string
  tracking: string
  pickupCode: string
  customer: string
  customerPhone: string
  products: CustomerOrderProduct[]
  point: string
  received: string
  status: PackageStatus
  deliveryDate: string
}

type CustomerOrderProduct = {
  link: string
  price: number | null
  quantity: number
  details: string
}

type OrderProductInput = {
  link: string
  price: string
  quantity: string
  details: string
  detailsOpen: boolean
}

type InstallPromptEvent = Event & {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>
}

type PriceBreakdown = {
  baseCents: number
  markupCents: number
  finalCents: number
}

type Locality = 'Chaparra' | 'Puerto Padre' | 'Delicia' | 'Lora'

type PickupPoint = {
  id: number
  name: string
  localities: Locality[]
  address: string
  hours: string
  active: boolean
  packages: number
}

type PaymentSettings = {
  cardNumber: string
  phoneNumber: string
  exchangeRate: number
}

type PaymentSettingsForm = {
  cardNumber: string
  phoneNumber: string
  exchangeRate: string
}

type Customer = {
  id: string
  fullName: string
  phone: string
  createdAt: string
}

type AdminCustomer = {
  id: string
  fullName: string
  phone: string
  createdAt: string
  orderCount: number
}

type CustomerTransferReceipt = {
  id: string
  status: 'pendiente' | 'aprobado' | 'rechazado'
  rejectionReason: string | null
  createdAt: string
  exchangeRate: number | null
}

type CustomerTransferRefund = {
  id: string
  status: 'pendiente' | 'devuelto'
  amountCents: number
  createdAt: string
  refundedAt: string | null
  customerSeenAt: string | null
}

type CustomerRefundForm = {
  cardNumber: string
  phoneNumber: string
}

type AdminTransferReceipt = {
  id: string
  orderId: string
  tracking: string
  customer: string
  customerPhone: string
  locality: string
  pickupPoint: string
  products: CustomerOrderProduct[]
  exchangeRate: number | null
  exchangeRateSource: 'saved' | 'current' | 'unavailable'
  expectedTransferCents: number | null
  storagePath: string
  imageUrl: string
  submittedAt: string
}

type AdminTransferRefund = {
  id: string
  receiptId: string
  orderId: string
  tracking: string
  customer: string
  customerPhone: string
  locality: string
  pickupPoint: string
  destinationCard: string
  destinationPhone: string
  amountCents: number
  imageUrl: string
  storagePath: string
  requestedAt: string
}

type CustomerOrder = {
  id: string
  tracking: string
  products: CustomerOrderProduct[]
  locality: Locality
  pickupPoint: string
  status: PackageStatus
  createdAt: string
  deliveryDate: string | null
  pickupCode?: string
  transferReceipt?: CustomerTransferReceipt
  transferRefund?: CustomerTransferRefund
}

const adminAuthEmail = 'admin@accounts.cupack.invalid'
const transferImageExtensions: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
}
const maxTransferImageSize = 10 * 1024 * 1024

function validateTransferImage(file: File) {
  if (!transferImageExtensions[file.type]) {
    throw new Error('El comprobante debe ser una imagen JPG, PNG o WebP.')
  }
  if (file.size > maxTransferImageSize) {
    throw new Error('La imagen no puede superar los 10 MB.')
  }
}

async function uploadTransferImage(userId: string, orderId: string, file: File) {
  validateTransferImage(file)
  const path = `${userId}/${orderId}/${crypto.randomUUID()}.${transferImageExtensions[file.type]}`
  const { error } = await supabase.storage
    .from('transfer-receipts')
    .upload(path, file, { contentType: file.type, cacheControl: '3600', upsert: false })
  if (error) throw error
  return path
}

function toE164Phone(value: string) {
  const trimmed = value.trim()
  const digits = trimmed.replace(/\D/g, '')
  if (trimmed.startsWith('+')) return `+${digits}`
  if (trimmed.startsWith('00')) return `+${digits.slice(2)}`
  return digits.length === 8 ? `+53${digits}` : `+${digits}`
}

function getErrorMessage(error: unknown) {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
    return error.message
  }
  return null
}

function getCustomerOrderError(error: unknown) {
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? error.code
    : null
  if (code === 'PGRST202' || code === 'PGRST204' || code === 'PGRST205' || code === '42P01') {
    return 'Falta configurar la base de datos de pedidos. Ejecuta supabase/schema.sql en el SQL Editor de Supabase.'
  }
  if (code === '42501') {
    return 'Supabase denegó el acceso a los pedidos. Vuelve a ejecutar supabase/schema.sql para configurar los permisos.'
  }
  return getErrorMessage(error)
}

function getPaymentSettingsError(error: unknown) {
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? error.code
    : null
  if (code === 'PGRST202' || code === 'PGRST204' || code === 'PGRST205' || code === '42P01') {
    return 'Falta ejecutar el SQL actualizado o configurar los datos de pago en Administración > Configuración.'
  }
  if (code === '42501') {
    return 'No se pudo consultar la tasa de cambio con esta cuenta.'
  }
  return getErrorMessage(error)
}

function getAdminAuthError(error: unknown) {
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? error.code
    : null
  if (code === 'PGRST202' || code === 'PGRST205' || code === '42P01') {
    return 'Falta configurar los permisos de administrador. Ejecuta el SQL actualizado en Supabase.'
  }
  if (code === '42501') {
    return 'Supabase denegó el acceso de administrador. Revisa las políticas ejecutando el SQL actualizado.'
  }
  return getErrorMessage(error)
}

async function hasAdminAccess(userId: string) {
  const { data, error } = await supabase
    .from('admin_users')
    .select('user_id')
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throw error
  return data !== null
}

function customerFromAuthUser(user: User): Customer | null {
  const fullName = user.user_metadata.full_name
  const phone = user.user_metadata.contact_phone || user.phone
  if (typeof fullName !== 'string' || typeof phone !== 'string') return null
  return { id: user.id, fullName, phone, createdAt: user.created_at }
}

const initialPoints: PickupPoint[] = [
  {
    id: 1,
    name: 'Punto de recogida',
    localities: ['Chaparra', 'Puerto Padre', 'Delicia', 'Lora'],
    address: 'Jesús Menéndez, El Batey, calle 13 #2 entre 2 y 4',
    hours: 'Lunes a viernes, de 9:00 a. m. a 10:00 p. m. (cerrado sábados y domingos)',
    active: true,
    packages: 0,
  },
]

const statusOptions: PackageStatus[] = [
  'Pendiente de compra', 'Comprado', 'En tránsito', 'Recibido en Cuba',
  'En traslado', 'Disponible para recoger', 'Entregado',
]

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function isValidPriceArray(value: unknown): value is number[] {
  return Array.isArray(value)
    && value.every((item) => typeof item === 'number' && Number.isFinite(item) && item > 0)
}

function isValidQuantityArray(value: unknown, length: number): value is number[] {
  return Array.isArray(value)
    && value.length === length
    && value.every((item) => typeof item === 'number' && Number.isInteger(item) && item > 0 && item <= 2147483647)
}

function mapOrderProducts(links: unknown, prices: unknown, details: unknown = null, quantities: unknown = null): CustomerOrderProduct[] {
  if (!isStringArray(links)) throw new Error('Los enlaces del pedido no tienen un formato válido.')
  const productDetails = details === null || details === undefined
    ? links.map(() => '')
    : isStringArray(details) && details.length === links.length
      ? details
      : null
  if (!productDetails) throw new Error('Los detalles de los productos no tienen un formato válido.')
  const productQuantities = quantities === null || quantities === undefined
    ? links.map(() => 1)
    : isValidQuantityArray(quantities, links.length)
      ? quantities
      : null
  if (!productQuantities) throw new Error('Las cantidades de los productos no tienen un formato válido.')
  if (prices === null) {
    return links.map((link, index) => ({ link, price: null, quantity: productQuantities[index], details: productDetails[index] }))
  }
  if (
    !isValidPriceArray(prices)
    || prices.length !== links.length
  ) {
    throw new Error('Los precios del pedido no tienen un formato válido.')
  }
  return links.map((link, index) => ({
    link,
    price: prices[index],
    quantity: productQuantities[index],
    details: productDetails[index],
  }))
}

function mapAdminOrder(value: unknown): PackageItem {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Supabase devolvió un pedido con formato no válido.')
  }
  const row = value as Record<string, unknown>
  const products = mapOrderProducts(row.links, row.prices, row.product_details, row.quantities)
  const status = typeof row.status === 'string'
    ? statusOptions.find((option) => option === row.status)
    : undefined
  if (
    typeof row.id !== 'string'
    || typeof row.tracking !== 'string'
    || typeof row.pickup_code !== 'string'
    || typeof row.customer_name !== 'string'
    || typeof row.customer_phone !== 'string'
    || typeof row.pickup_point !== 'string'
    || typeof row.created_at !== 'string'
    || (row.delivery_date !== null && typeof row.delivery_date !== 'string')
    || !status
  ) {
    throw new Error('Supabase devolvió un pedido con datos no válidos.')
  }

  const createdAt = new Date(row.created_at)
  const deliveredAt = row.delivery_date ? new Date(row.delivery_date) : null
  if (Number.isNaN(createdAt.getTime()) || (deliveredAt && Number.isNaN(deliveredAt.getTime()))) {
    throw new Error('Supabase devolvió una fecha de pedido no válida.')
  }

  return {
    id: row.id,
    tracking: row.tracking,
    pickupCode: row.pickup_code,
    customer: row.customer_name,
    customerPhone: row.customer_phone,
    products,
    point: row.pickup_point,
    received: createdAt.toLocaleDateString('es-CU', { dateStyle: 'medium' }),
    status,
    deliveryDate: deliveredAt
      ? deliveredAt.toLocaleString('es-CU', { dateStyle: 'medium', timeStyle: 'short' })
      : '—',
  }
}

function mapAdminCustomer(value: unknown): AdminCustomer {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Supabase devolvió una cuenta de cliente con formato no válido.')
  }
  const row = value as Record<string, unknown>
  const orderCount = Number(row.order_count)
  if (
    typeof row.id !== 'string'
    || typeof row.full_name !== 'string'
    || typeof row.phone !== 'string'
    || typeof row.created_at !== 'string'
    || !Number.isInteger(orderCount)
    || orderCount < 0
    || Number.isNaN(new Date(row.created_at).getTime())
  ) {
    throw new Error('Supabase devolvió una cuenta de cliente con datos no válidos.')
  }

  return {
    id: row.id,
    fullName: row.full_name,
    phone: row.phone,
    createdAt: row.created_at,
    orderCount,
  }
}

function calculateTransferAmountCents(products: CustomerOrderProduct[], exchangeRate: number | null) {
  if (exchangeRate === null || products.some((product) => product.price === null)) return null
  return products.reduce(
    (total, product) => total + Math.round(Math.round((product.price ?? 0) * product.quantity * 100) * exchangeRate),
    0,
  )
}

function mapAdminTransferReceipt(value: unknown, fallbackExchangeRate: number | null): Omit<AdminTransferReceipt, 'imageUrl'> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Supabase devolvió un comprobante con formato no válido.')
  }
  const row = value as Record<string, unknown>
  const savedExchangeRate = row.exchange_rate === null || row.exchange_rate === undefined
    ? null
    : Number(row.exchange_rate)
  if (
    typeof row.receipt_id !== 'string'
    || typeof row.order_id !== 'string'
    || typeof row.tracking !== 'string'
    || typeof row.customer_name !== 'string'
    || typeof row.customer_phone !== 'string'
    || typeof row.locality !== 'string'
    || typeof row.pickup_point !== 'string'
    || typeof row.storage_path !== 'string'
    || typeof row.submitted_at !== 'string'
    || (savedExchangeRate !== null && (!Number.isFinite(savedExchangeRate) || savedExchangeRate <= 0))
    || Number.isNaN(new Date(row.submitted_at).getTime())
  ) {
    throw new Error('Supabase devolvió un comprobante con datos no válidos.')
  }

  const products = mapOrderProducts(row.links, row.prices, null, row.quantities)
  const exchangeRate = savedExchangeRate ?? fallbackExchangeRate
  const exchangeRateSource = savedExchangeRate !== null ? 'saved' : exchangeRate !== null ? 'current' : 'unavailable'

  return {
    id: row.receipt_id,
    orderId: row.order_id,
    tracking: row.tracking,
    customer: row.customer_name,
    customerPhone: row.customer_phone,
    locality: row.locality,
    pickupPoint: row.pickup_point,
    products,
    exchangeRate,
    exchangeRateSource,
    expectedTransferCents: calculateTransferAmountCents(products, exchangeRate),
    storagePath: row.storage_path,
    submittedAt: row.submitted_at,
  }
}

function mapAdminTransferRefund(value: unknown): Omit<AdminTransferRefund, 'imageUrl'> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Supabase devolvió una solicitud de devolución con formato no válido.')
  }
  const row = value as Record<string, unknown>
  const amountCents = Math.round(Number(row.amount_cup) * 100)
  if (
    typeof row.refund_id !== 'string'
    || typeof row.receipt_id !== 'string'
    || typeof row.order_id !== 'string'
    || typeof row.tracking !== 'string'
    || typeof row.customer_name !== 'string'
    || typeof row.customer_phone !== 'string'
    || typeof row.locality !== 'string'
    || typeof row.pickup_point !== 'string'
    || typeof row.destination_card !== 'string'
    || typeof row.destination_phone !== 'string'
    || typeof row.storage_path !== 'string'
    || typeof row.requested_at !== 'string'
    || Number.isNaN(new Date(row.requested_at).getTime())
    || !Number.isSafeInteger(amountCents)
    || amountCents <= 0
  ) {
    throw new Error('Supabase devolvió una solicitud de devolución con datos no válidos.')
  }

  return {
    id: row.refund_id,
    receiptId: row.receipt_id,
    orderId: row.order_id,
    tracking: row.tracking,
    customer: row.customer_name,
    customerPhone: row.customer_phone,
    locality: row.locality,
    pickupPoint: row.pickup_point,
    destinationCard: row.destination_card,
    destinationPhone: row.destination_phone,
    amountCents,
    storagePath: row.storage_path,
    requestedAt: row.requested_at,
  }
}

function calculatePriceBreakdown(price: number): PriceBreakdown {
  const baseCents = Math.round(price * 100)
  const finalCents = Math.round((baseCents * 13) / 10)
  return { baseCents, markupCents: finalCents - baseCents, finalCents }
}

function formatPrice(cents: number) {
  return (cents / 100).toLocaleString('es-CU', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
}

function formatCupAmount(cents: number) {
  return `${formatPrice(cents)} CUP`
}

function mapPaymentSettings(value: unknown): PaymentSettings {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Supabase devolvió la configuración de pago con formato no válido.')
  }
  const row = value as Record<string, unknown>
  const exchangeRate = Number(row.exchange_rate)
  if (
    typeof row.card_number !== 'string'
    || !/^\d{16}$/.test(row.card_number)
    || typeof row.phone_number !== 'string'
    || !/^\+53\d{8}$/.test(row.phone_number)
    || !Number.isFinite(exchangeRate)
    || exchangeRate <= 0
    || exchangeRate > 1000000
  ) {
    throw new Error('La configuración de pago está incompleta. Revisa el panel de administración.')
  }
  return {
    cardNumber: row.card_number,
    phoneNumber: row.phone_number,
    exchangeRate,
  }
}

function keepSheinUrl(value: string) {
  const match = value.match(/https?:\/\/[^\s]+/i)
  if (!match) return value.trim()

  return match[0].replace(/[),.;]+$/, '')
}

function App() {
  const [showAdmin, setShowAdmin] = useState(false)
  const [showLogin, setShowLogin] = useState(false)
  const [loginError, setLoginError] = useState('')
  const [loginBusy, setLoginBusy] = useState(false)
  const [customer, setCustomer] = useState<Customer | null>(null)
  const [showCustomerProfile, setShowCustomerProfile] = useState(false)
  const [activeNav, setActiveNav] = useState('Paquetes')
  const [packages, setPackages] = useState<PackageItem[]>([])
  const [points, setPoints] = useState(initialPoints)
  const [selectedPackage, setSelectedPackage] = useState<PackageItem | null>(null)
  const [notificationsOpen, setNotificationsOpen] = useState(false)
  const [adminOrdersLoading, setAdminOrdersLoading] = useState(false)
  const [adminOrdersError, setAdminOrdersError] = useState('')
  const [adminOrdersRefresh, setAdminOrdersRefresh] = useState(0)
  const [adminCustomers, setAdminCustomers] = useState<AdminCustomer[]>([])
  const [adminCustomersLoading, setAdminCustomersLoading] = useState(false)
  const [adminCustomersError, setAdminCustomersError] = useState('')
  const [adminCustomersRefresh, setAdminCustomersRefresh] = useState(0)
  const [adminTransfers, setAdminTransfers] = useState<AdminTransferReceipt[]>([])
  const [adminTransfersLoading, setAdminTransfersLoading] = useState(false)
  const [adminTransfersError, setAdminTransfersError] = useState('')
  const [adminTransfersRefresh, setAdminTransfersRefresh] = useState(0)
  const [transferReviewBusyId, setTransferReviewBusyId] = useState<string | null>(null)
  const [adminRefunds, setAdminRefunds] = useState<AdminTransferRefund[]>([])
  const [adminRefundsLoading, setAdminRefundsLoading] = useState(false)
  const [adminRefundsError, setAdminRefundsError] = useState('')
  const [adminRefundsRefresh, setAdminRefundsRefresh] = useState(0)
  const [refundReviewBusyId, setRefundReviewBusyId] = useState<string | null>(null)
  const [statusSaving, setStatusSaving] = useState(false)
  const [paymentSettingsForm, setPaymentSettingsForm] = useState<PaymentSettingsForm>({
    cardNumber: '',
    phoneNumber: '',
    exchangeRate: '975',
  })
  const [paymentSettingsLoading, setPaymentSettingsLoading] = useState(false)
  const [paymentSettingsSaving, setPaymentSettingsSaving] = useState(false)
  const [paymentSettingsError, setPaymentSettingsError] = useState('')
  const [paymentSettingsMessage, setPaymentSettingsMessage] = useState('')
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('Todos los estados')
  const [pointFilter, setPointFilter] = useState<string | null>(null)
  const [showPointModal, setShowPointModal] = useState(false)
  const [showVerifyModal, setShowVerifyModal] = useState(false)
  const [showDeleteOrderModal, setShowDeleteOrderModal] = useState(false)
  const [verifyCode, setVerifyCode] = useState('')
  const [verifyError, setVerifyError] = useState('')
  const [deleteOrderBusy, setDeleteOrderBusy] = useState(false)
  const [deleteOrderError, setDeleteOrderError] = useState('')
  const [toast, setToast] = useState('')

  useEffect(() => {
    let active = true
    const subscription = supabase.auth.onAuthStateChange((_event, session) => {
      if (!active) return
      const nextCustomer = session ? customerFromAuthUser(session.user) : null
      if (session && !nextCustomer && session.user.email !== adminAuthEmail) {
        console.error('La sesión de Supabase no contiene el perfil del cliente.')
      }
      setCustomer(nextCustomer)
    })
    return () => {
      active = false
      subscription.data.subscription.unsubscribe()
    }
  }, [])

  const filteredPackages = useMemo(() => packages.filter((item) => {
    const matchesSearch = `${item.tracking} ${item.customer}`.toLowerCase().includes(search.toLowerCase())
    const matchesStatus = statusFilter === 'Todos los estados' || item.status === statusFilter
    const matchesPoint = pointFilter === null || item.point === pointFilter
    return matchesSearch && matchesStatus && matchesPoint
  }), [packages, search, statusFilter, pointFilter])

  const pendingOrderPackages = useMemo(
    () => packages.filter((item) => item.status === 'Pendiente de compra'),
    [packages],
  )

  useEffect(() => {
    if (filteredPackages.some((item) => item.id === selectedPackage?.id)) return
    setSelectedPackage(filteredPackages[0] || null)
  }, [filteredPackages, selectedPackage])

  useEffect(() => {
    if (!showAdmin) return
    let active = true
    async function loadAdminOrders() {
      setAdminOrdersLoading(true)
      setAdminOrdersError('')
      try {
        const { data, error } = await supabase.rpc('get_admin_customer_orders')
        if (error) throw error
        if (!Array.isArray(data)) throw new Error('Supabase devolvió una lista de pedidos no válida.')
        const rows: unknown[] = data
        const loadedPackages = rows.map(mapAdminOrder)
        if (!active) return
        setPackages(loadedPackages)
        setSelectedPackage(loadedPackages[0] || null)
      } catch (cause: unknown) {
        if (active) setAdminOrdersError(getAdminAuthError(cause) || 'No se pudieron cargar los pedidos de clientes.')
      } finally {
        if (active) setAdminOrdersLoading(false)
      }
    }

    void loadAdminOrders()
    return () => { active = false }
  }, [showAdmin, adminOrdersRefresh])

  useEffect(() => {
    if (!showAdmin || activeNav !== 'Configuración') return
    let active = true
    async function loadPaymentSettings() {
      setPaymentSettingsLoading(true)
      setPaymentSettingsError('')
      setPaymentSettingsMessage('')
      try {
        const { data, error } = await supabase.rpc('get_customer_payment_settings')
        if (error) throw error
        if (!Array.isArray(data)) throw new Error('Supabase devolvió la configuración de pago con formato no válido.')
        if (!active || data.length === 0) return
        const settings = mapPaymentSettings(data[0])
        setPaymentSettingsForm({
          cardNumber: settings.cardNumber.replace(/(\d{4})(?=\d)/g, '$1 '),
          phoneNumber: settings.phoneNumber,
          exchangeRate: String(settings.exchangeRate),
        })
      } catch (cause: unknown) {
        if (active) setPaymentSettingsError(getAdminAuthError(cause) || 'No se pudo cargar la configuración de pago.')
      } finally {
        if (active) setPaymentSettingsLoading(false)
      }
    }

    void loadPaymentSettings()
    return () => { active = false }
  }, [showAdmin, activeNav])

  useEffect(() => {
    if (!showAdmin || activeNav !== 'Clientes') return
    let active = true
    async function loadAdminCustomers() {
      setAdminCustomersLoading(true)
      setAdminCustomersError('')
      try {
        const { data, error } = await supabase.rpc('get_admin_customers')
        if (error) throw error
        if (!Array.isArray(data)) throw new Error('Supabase devolvió una lista de clientes no válida.')
        const loadedCustomers = data.map(mapAdminCustomer)
        if (active) setAdminCustomers(loadedCustomers)
      } catch (cause: unknown) {
        if (active) setAdminCustomersError(getAdminAuthError(cause) || 'No se pudieron cargar las cuentas de clientes.')
      } finally {
        if (active) setAdminCustomersLoading(false)
      }
    }

    void loadAdminCustomers()
    return () => { active = false }
  }, [showAdmin, activeNav, adminCustomersRefresh])

  useEffect(() => {
    if (!showAdmin) return
    let active = true
    async function loadAdminTransfers() {
      setAdminTransfersLoading(true)
      setAdminTransfersError('')
      try {
        const { data, error } = await supabase.rpc('get_admin_transfer_receipts')
        if (error) throw error
        if (!Array.isArray(data)) throw new Error('Supabase devolvió una lista de comprobantes no válida.')
        const initiallyMapped = data.map((row) => mapAdminTransferReceipt(row, null))
        let fallbackExchangeRate: number | null = null
        if (initiallyMapped.some((receipt) => receipt.exchangeRate === null)) {
          const { data: settings, error: settingsError } = await supabase.rpc('get_customer_payment_settings')
          if (settingsError) throw settingsError
          if (Array.isArray(settings) && settings.length > 0) {
            fallbackExchangeRate = mapPaymentSettings(settings[0]).exchangeRate
          }
        }
        const receipts = await Promise.all(data.map(async (row) => {
          const receipt = mapAdminTransferReceipt(row, fallbackExchangeRate)
          const { data: signedImage, error: signedImageError } = await supabase.storage
            .from('transfer-receipts')
            .createSignedUrl(receipt.storagePath, 3600)
          if (signedImageError) throw signedImageError
          return { ...receipt, imageUrl: signedImage.signedUrl }
        }))
        if (active) setAdminTransfers(receipts)
      } catch (cause: unknown) {
        if (active) setAdminTransfersError(getAdminAuthError(cause) || 'No se pudieron cargar los comprobantes de transferencia.')
      } finally {
        if (active) setAdminTransfersLoading(false)
      }
    }

    void loadAdminTransfers()
    return () => { active = false }
  }, [showAdmin, adminTransfersRefresh])

  useEffect(() => {
    if (!showAdmin) return
    let active = true
    async function loadAdminRefunds() {
      setAdminRefundsLoading(true)
      setAdminRefundsError('')
      try {
        const { data, error } = await supabase.rpc('get_admin_transfer_refunds')
        if (error) throw error
        if (!Array.isArray(data)) throw new Error('Supabase devolvió una lista de devoluciones no válida.')
        const refunds = await Promise.all(data.map(async (row) => {
          const refund = mapAdminTransferRefund(row)
          const { data: signedImage, error: signedImageError } = await supabase.storage
            .from('transfer-receipts')
            .createSignedUrl(refund.storagePath, 3600)
          if (signedImageError) throw signedImageError
          return { ...refund, imageUrl: signedImage.signedUrl }
        }))
        if (active) setAdminRefunds(refunds)
      } catch (cause: unknown) {
        if (active) setAdminRefundsError(getAdminAuthError(cause) || 'No se pudieron cargar las solicitudes de devolución.')
      } finally {
        if (active) setAdminRefundsLoading(false)
      }
    }

    void loadAdminRefunds()
    return () => { active = false }
  }, [showAdmin, adminRefundsRefresh])

  const notify = (message: string) => {
    setToast(message)
    window.setTimeout(() => setToast(''), 2600)
  }

  const openPendingOrder = (item: PackageItem) => {
    setActiveNav('Paquetes')
    setSearch('')
    setStatusFilter('Todos los estados')
    setPointFilter(null)
    setSelectedPackage(item)
    setNotificationsOpen(false)
  }

  const reviewTransferReceipt = async (receipt: AdminTransferReceipt, approve: boolean) => {
    setTransferReviewBusyId(receipt.id)
    setAdminTransfersError('')
    try {
      const { error } = await supabase.rpc('admin_review_transfer_receipt', {
        p_receipt_id: receipt.id,
        p_approve: approve,
      })
      if (error) throw error
      setAdminTransfersRefresh((current) => current + 1)
      setAdminOrdersRefresh((current) => current + 1)
      notify(approve ? 'Transferencia aprobada; pedido enviado a Pendiente de compra.' : 'Comprobante rechazado; el cliente podrá enviar otro.')
    } catch (cause: unknown) {
      setAdminTransfersError(getAdminAuthError(cause) || 'No se pudo revisar el comprobante.')
    } finally {
      setTransferReviewBusyId(null)
    }
  }

  const markTransferRefundComplete = async (refund: AdminTransferRefund) => {
    setRefundReviewBusyId(refund.id)
    setAdminRefundsError('')
    try {
      const { error } = await supabase.rpc('admin_mark_transfer_refunded', {
        p_refund_id: refund.id,
      })
      if (error) throw error
      setAdminRefundsRefresh((current) => current + 1)
      setAdminOrdersRefresh((current) => current + 1)
      notify(`Reintegro completo de ${formatCupAmount(refund.amountCents)} registrado.`)
    } catch (cause: unknown) {
      setAdminRefundsError(getAdminAuthError(cause) || 'No se pudo registrar la devolución.')
    } finally {
      setRefundReviewBusyId(null)
    }
  }

  useEffect(() => {
    if (window.location.pathname !== '/admin') return
    let active = true
    async function restoreAdminSession() {
      try {
        const { data, error } = await supabase.auth.getSession()
        if (error) throw error
        if (!active) return
        if (!data.session) {
          setLoginError('')
          setShowLogin(true)
          return
        }

        if (await hasAdminAccess(data.session.user.id)) {
          if (!active) return
          setShowAdmin(true)
          window.history.replaceState({}, '', '/admin')
        } else if (active) {
          setLoginError('Esta cuenta no está autorizada como administradora.')
          setShowLogin(true)
        }
      } catch (cause: unknown) {
        if (!active) return
        setLoginError(getAdminAuthError(cause) || 'No se pudo verificar la sesión con Supabase.')
        setShowLogin(true)
      }
    }

    void restoreAdminSession()
    return () => { active = false }
  }, [])

  const loginAdmin = async (username: string, password: string) => {
    setLoginBusy(true)
    setLoginError('')
    try {
      if (username.trim().toLowerCase() !== 'admin') {
        setLoginError('Usuario o contraseña incorrectos.')
        return
      }

      const { data, error } = await supabase.auth.signInWithPassword({
        email: adminAuthEmail,
        password,
      })
      if (error) {
        if (error.message.toLowerCase().includes('invalid login credentials')) {
          setLoginError('Usuario o contraseña incorrectos.')
          return
        }
        throw error
      }

      let authorized: boolean
      try {
        authorized = await hasAdminAccess(data.user.id)
      } catch (cause: unknown) {
        const { error: signOutError } = await supabase.auth.signOut()
        if (signOutError) throw signOutError
        throw cause
      }
      if (!authorized) {
        const { error: signOutError } = await supabase.auth.signOut()
        if (signOutError) throw signOutError
        setLoginError('La cuenta existe, pero no está autorizada como administradora.')
        return
      }

      setShowLogin(false)
      setShowAdmin(true)
      window.history.replaceState({}, '', '/admin')
    } catch (cause: unknown) {
      setLoginError(getAdminAuthError(cause) || 'No se pudo conectar con Supabase.')
    } finally {
      setLoginBusy(false)
    }
  }

  const logoutAdmin = async () => {
    try {
      const { error } = await supabase.auth.signOut()
      if (error) throw error
      setShowAdmin(false)
      window.history.replaceState({}, '', '/')
    } catch {
      notify('No se pudo cerrar la sesión. Inténtalo de nuevo.')
    }
  }

  const logoutCustomer = async () => {
    try {
      const { error } = await supabase.auth.signOut()
      if (error) throw error
      setCustomer(null)
      setShowCustomerProfile(false)
    } catch {
      notify('No se pudo cerrar la sesión. Inténtalo de nuevo.')
    }
  }

  const persistOrderStatus = async (item: PackageItem, status: PackageStatus) => {
    const { error } = await supabase.rpc('admin_update_customer_order_status', {
      order_id: item.id,
      new_status: status,
    })
    if (error) throw error

    const updatedPackage = {
      ...item,
      status,
      deliveryDate: status === 'Entregado'
        ? new Date().toLocaleString('es-CU', { dateStyle: 'medium', timeStyle: 'short' })
        : '—',
    }
    setPackages((current) => current.map((currentItem) => currentItem.id === item.id ? updatedPackage : currentItem))
    setSelectedPackage((current) => current?.id === item.id ? updatedPackage : current)
  }

  const changeOrderStatus = async (item: PackageItem, status: PackageStatus) => {
    setStatusSaving(true)
    try {
      await persistOrderStatus(item, status)
      notify('Estado del pedido actualizado.')
    } catch (cause: unknown) {
      notify(getAdminAuthError(cause) || 'No se pudo actualizar el pedido.')
    } finally {
      setStatusSaving(false)
    }
  }

  const verifyDelivery = async () => {
    if (!selectedPackage) return
    if (verifyCode.trim().toUpperCase() !== selectedPackage.pickupCode) {
      setVerifyError('El código no coincide con este paquete.')
      return
    }
    setStatusSaving(true)
    try {
      await persistOrderStatus(selectedPackage, 'Entregado')
      setVerifyCode('')
      setVerifyError('')
      setShowVerifyModal(false)
      notify('Entrega confirmada y registrada')
    } catch (cause: unknown) {
      setVerifyError(getAdminAuthError(cause) || 'No se pudo actualizar el pedido.')
    } finally {
      setStatusSaving(false)
    }
  }

  const deleteSelectedOrder = async () => {
    if (!selectedPackage) return
    setDeleteOrderBusy(true)
    setDeleteOrderError('')
    try {
      const { error } = await supabase.rpc('admin_delete_customer_order', {
        order_id: selectedPackage.id,
      })
      if (error) throw error

      const remainingPackages = packages.filter((item) => item.id !== selectedPackage.id)
      setPackages(remainingPackages)
      setSelectedPackage(remainingPackages[0] || null)
      setShowDeleteOrderModal(false)
      notify('Pedido eliminado.')
    } catch (cause: unknown) {
      setDeleteOrderError(getAdminAuthError(cause) || 'No se pudo eliminar el pedido.')
    } finally {
      setDeleteOrderBusy(false)
    }
  }

  const savePaymentSettings = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setPaymentSettingsError('')
    setPaymentSettingsMessage('')

    const cardNumber = paymentSettingsForm.cardNumber.replace(/\D/g, '')
    const phoneNumber = toE164Phone(paymentSettingsForm.phoneNumber)
    const exchangeRate = Number(paymentSettingsForm.exchangeRate)
    if (cardNumber.length !== 16) {
      setPaymentSettingsError('La tarjeta debe tener 16 dígitos.')
      return
    }
    if (!/^\+53\d{8}$/.test(phoneNumber)) {
      setPaymentSettingsError('Escribe un número cubano válido de 8 dígitos.')
      return
    }
    if (!Number.isFinite(exchangeRate) || exchangeRate <= 0 || exchangeRate > 1000000) {
      setPaymentSettingsError('La tasa debe estar entre 0 y 1 000 000 CUP por USD.')
      return
    }

    setPaymentSettingsSaving(true)
    try {
      const { error } = await supabase.rpc('admin_update_payment_settings', {
        p_card_number: cardNumber,
        p_phone_number: phoneNumber,
        p_exchange_rate: exchangeRate,
      })
      if (error) throw error
      setPaymentSettingsForm((current) => ({
        ...current,
        cardNumber: cardNumber.replace(/(\d{4})(?=\d)/g, '$1 '),
        phoneNumber,
      }))
      setPaymentSettingsMessage('Datos de pago guardados.')
    } catch (cause: unknown) {
      setPaymentSettingsError(getAdminAuthError(cause) || 'No se pudieron guardar los datos de pago.')
    } finally {
      setPaymentSettingsSaving(false)
    }
  }

  const createPoint = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const localitySelection = String(form.get('locality'))
    const point: PickupPoint = {
      id: Date.now(),
      name: String(form.get('name')),
      localities: localitySelection === 'all'
        ? ['Chaparra', 'Puerto Padre', 'Delicia', 'Lora']
        : localitySelection === 'both'
          ? ['Chaparra', 'Puerto Padre']
          : [localitySelection as Locality],
      address: String(form.get('address')),
      hours: String(form.get('hours')),
      active: true,
      packages: 0,
    }
    setPoints((current) => [...current, point])
    setShowPointModal(false)
    notify('Punto de recogida creado')
  }

  if (!showAdmin) {
    return (
      <>
        {showCustomerProfile && customer
          ? <CustomerProfile customer={customer} onBack={() => setShowCustomerProfile(false)} onLogout={logoutCustomer} />
          : <HomePage
            points={points}
            customer={customer}
            onOpenProfile={() => setShowCustomerProfile(true)}
            onCustomerAuthenticated={setCustomer}
            onOrderCreated={() => setShowCustomerProfile(true)}
          />}
        {showLogin && <AdminLoginModal
          onClose={() => {
            setShowLogin(false)
            if (window.location.pathname === '/admin') window.history.replaceState({}, '', '/')
          }}
          onLogin={loginAdmin}
          error={loginError}
          busy={loginBusy}
        />}
      </>
    )
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark"><Package size={21} strokeWidth={2.2} /></div>
          <span>FashionShop</span>
        </div>
        <nav className="nav">
          {[
            ['Paquetes', Package],
            ['Transferencias', CreditCard],
            ['Devoluciones', CreditCard],
            ['Puntos de recogida', MapPin],
            ['Clientes', Users],
            ['Configuración', Settings],
          ].map(([label, Icon]) => (
            <button
              key={String(label)}
              className={activeNav === label ? 'nav-item active' : 'nav-item'}
              onClick={() => setActiveNav(String(label))}
              aria-label={label === 'Transferencias'
                ? `Transferencias, ${adminTransfers.length} pendientes`
                : label === 'Devoluciones'
                  ? `Devoluciones, ${adminRefunds.length} pendientes`
                  : String(label)}
              title={String(label)}
            >
              <Icon size={18} />
              <span>{String(label)}</span>
              {label === 'Transferencias' && adminTransfers.length > 0 && (
                <span className="nav-count">{adminTransfers.length > 9 ? '9+' : adminTransfers.length}</span>
              )}
              {label === 'Devoluciones' && adminRefunds.length > 0 && (
                <span className="nav-count">{adminRefunds.length > 9 ? '9+' : adminRefunds.length}</span>
              )}
            </button>
          ))}
        </nav>
        <div className="admin-card">
          <div className="avatar">AM</div>
          <div>
            <strong>Admin</strong>
            <span>Las Tunas</span>
          </div>
          <ChevronDown size={16} />
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <h1>{activeNav}</h1>
          <div className="top-actions">
            <button className="home-link" onClick={() => { window.history.replaceState({}, '', '/'); setShowAdmin(false) }}>Ver página pública</button>
            <button className="home-link" onClick={logoutAdmin}>Cerrar sesión</button>
            <div className="notification-wrap">
              <button
                className="icon-button notification-button"
                aria-label={`Notificaciones: ${pendingOrderPackages.length} pedidos pendientes por comprar`}
                aria-expanded={notificationsOpen}
                aria-controls="pending-order-notifications"
                onClick={() => setNotificationsOpen((open) => !open)}
              >
                <Bell size={19} />
                {pendingOrderPackages.length > 0 && (
                  <span className="notification-count">{pendingOrderPackages.length > 9 ? '9+' : pendingOrderPackages.length}</span>
                )}
              </button>
              {notificationsOpen && (
                <div className="notification-dropdown" id="pending-order-notifications" role="region" aria-label="Pedidos pendientes por comprar">
                  <div className="notification-heading">
                    <strong>Pedidos pendientes por comprar</strong>
                    <span>{pendingOrderPackages.length}</span>
                  </div>
                  {adminOrdersLoading
                    ? <p className="notification-empty">Cargando pedidos…</p>
                    : adminOrdersError
                      ? <p className="notification-empty notification-error" role="alert">{adminOrdersError}</p>
                      : pendingOrderPackages.length > 0
                        ? <div className="notification-list">
                          {pendingOrderPackages.map((item) => (
                            <button className="notification-item" key={item.id} onClick={() => openPendingOrder(item)}>
                              <span><strong>{item.tracking}</strong><small>{item.customer}</small></span>
                              <small>{item.products.length} {item.products.length === 1 ? 'artículo' : 'artículos'}</small>
                            </button>
                          ))}
                        </div>
                        : <p className="notification-empty">No hay pedidos pendientes por comprar.</p>}
                </div>
              )}
            </div>
            <div className="divider" />
            <span className="top-admin">Administración</span>
          </div>
        </header>

        {activeNav === 'Paquetes' && (
          <div className="content">
            <section className="toolbar">
              <div className="search-wrap">
                <Search size={17} />
                <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar por código o cliente" />
              </div>
              <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
                <option>Todos los estados</option>
                {statusOptions.map((status) => <option key={status}>{status}</option>)}
              </select>
              <div className="toolbar-actions">
                {pointFilter && (
                  <button className="secondary-button" onClick={() => setPointFilter(null)}>
                    Ver todos los pedidos
                  </button>
                )}
                <button
                  className="primary-button"
                  onClick={() => setAdminOrdersRefresh((current) => current + 1)}
                  disabled={adminOrdersLoading}
                >
                  Actualizar pedidos
                </button>
              </div>
            </section>

            <div className="package-layout">
              <section className="table-card">
                <table>
                  <thead>
                    <tr>
                      <th>Código</th>
                      <th>Cliente</th>
                      <th>Punto</th>
                      <th>Estado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredPackages.map((item) => (
                      <tr
                        key={item.id}
                        className={selectedPackage?.id === item.id ? 'selected-row' : ''}
                        onClick={() => setSelectedPackage(item)}
                      >
                        <td><strong>{item.tracking}</strong></td>
                        <td>{item.customer}</td>
                        <td>{item.point}</td>
                        <td><StatusBadge status={item.status} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {adminOrdersLoading && <div className="empty-state">Cargando pedidos de clientes…</div>}
                {adminOrdersError && <div className="form-error" role="alert">{adminOrdersError}</div>}
                {!adminOrdersLoading && filteredPackages.length === 0 && (
                  <div className="empty-state">
                    {pointFilter
                      ? 'Este punto todavía no tiene pedidos de clientes.'
                      : packages.length === 0 ? 'Todavía no hay pedidos enviados por clientes.' : 'No se encontraron pedidos.'}
                  </div>
                )}
              </section>

              <aside className="detail-card">
                {selectedPackage ? (
                  <>
                    <div className="detail-header">
                      <div>
                        <span className="eyebrow">PEDIDO DE CLIENTE</span>
                        <h2>{selectedPackage.tracking}</h2>
                      </div>
                      <StatusBadge status={selectedPackage.status} />
                    </div>
                    <div className="detail-section">
                      <span className="detail-label">Cliente</span>
                      <strong>{selectedPackage.customer}</strong>
                      <span>{selectedPackage.customerPhone}</span>
                    </div>
                    <div className="detail-section">
                      <span className="detail-label">Punto de recogida</span>
                      <strong><MapPin size={15} /> {selectedPackage.point}</strong>
                    </div>
                    <div className="detail-section admin-order-products">
                      <span className="detail-label">Productos, precios e información</span>
                      {selectedPackage.products.map((product, index) => (
                        <div className="admin-order-product" key={`${selectedPackage.id}-${index}`}>
                          <div className="admin-order-product-info">
                            <a href={product.link} target="_blank" rel="noreferrer">Ver producto {index + 1} · Cantidad: {product.quantity}</a>
                            {product.details && <span className="product-details">{product.details}</span>}
                          </div>
                          {product.price !== null && (
                            <strong>
                              Shein {formatPrice(calculatePriceBreakdown(product.price * product.quantity).baseCents)}
                              {' · Servicio al entregar '}
                              {formatPrice(calculatePriceBreakdown(product.price * product.quantity).markupCents)}
                            </strong>
                          )}
                        </div>
                      ))}
                    </div>
                    <div className="detail-grid">
                      <div><span className="detail-label">Recepción</span><strong>{selectedPackage.received}</strong></div>
                      <div><span className="detail-label">Entrega</span><strong>{selectedPackage.deliveryDate}</strong></div>
                    </div>
                    <div className="detail-section status-section">
                      <span className="detail-label">Estado logístico</span>
                      <select
                        value={selectedPackage.status}
                        disabled={statusSaving}
                        onChange={(event) => {
                          const nextStatus = statusOptions.find((status) => status === event.target.value)
                          if (nextStatus && nextStatus !== 'Entregado') {
                            void changeOrderStatus(selectedPackage, nextStatus)
                          }
                        }}
                      >
                        {statusOptions
                          .filter((status) => status !== 'Entregado' || selectedPackage.status === 'Entregado')
                          .map((status) => <option key={status}>{status}</option>)}
                      </select>
                    </div>
                    {selectedPackage.status !== 'Entregado' ? (
                      <button
                        className="verify-button"
                        onClick={() => setShowVerifyModal(true)}
                        disabled={selectedPackage.status !== 'Disponible para recoger' || statusSaving}
                      >
                        <ClipboardCheck size={18} /> Verificar y entregar
                      </button>
                    ) : (
                      <div className="delivered-note"><ClipboardCheck size={17} /> Entrega registrada</div>
                    )}
                    <button
                      className="delete-order-button"
                      onClick={() => {
                        setDeleteOrderError('')
                        setShowDeleteOrderModal(true)
                      }}
                      disabled={deleteOrderBusy}
                    >
                      Eliminar pedido
                    </button>
                  </>
                ) : (
                  <div className="empty-state">
                    {adminOrdersLoading ? 'Cargando pedido…' : 'Selecciona un pedido de cliente para ver sus detalles.'}
                  </div>
                )}
              </aside>
            </div>
          </div>
        )}

        {activeNav === 'Puntos de recogida' && (
          <div className="content">
            <section className="points-toolbar">
              <p>{points.length} puntos registrados</p>
              <button className="primary-button" onClick={() => setShowPointModal(true)}><Plus size={18} /> Crear punto</button>
            </section>
            <div className="points-grid">
              {points.map((point) => (
                <article className="point-card" key={point.id}>
                  <div className="point-card-header">
                    <div className="point-icon"><MapPin size={20} /></div>
                    <label className="switch">
                      <input type="checkbox" checked={point.active} onChange={() => setPoints((current) => current.map((item) => item.id === point.id ? { ...item, active: !item.active } : item))} />
                      <span />
                    </label>
                  </div>
                  <h2>{point.name}</h2>
                  <span className="locality">{point.localities.join(' y ')}</span>
                  <div className="point-info"><MapPin size={15} /><span>{point.address}</span></div>
                  <div className="point-info"><Truck size={15} /><span>{point.hours}</span></div>
                  <div className="point-footer">
                    <span>{packages.filter((item) => item.point === point.address).length} pedidos asignados</span>
                    <button onClick={() => {
                      setPointFilter(point.address)
                      setSearch('')
                      setStatusFilter('Todos los estados')
                      setActiveNav('Paquetes')
                    }}>Ver pedidos</button>
                  </div>
                </article>
              ))}
            </div>
          </div>
        )}

        {activeNav === 'Transferencias' && (
          <div className="content">
            <section className="customers-toolbar">
              <div>
                <span className="section-kicker">REVISIÓN DE PAGOS</span>
                <h2>Transferencias pendientes</h2>
                <p>Revisa la captura y aprueba el pago para enviar el pedido a Pendiente de compra.</p>
              </div>
              <div className="customer-actions">
                <span>{adminTransfers.length} pendientes</span>
                <button className="primary-button" onClick={() => setAdminTransfersRefresh((current) => current + 1)} disabled={adminTransfersLoading}>
                  {adminTransfersLoading ? 'Actualizando…' : 'Actualizar transferencias'}
                </button>
              </div>
            </section>
            {adminTransfersError && <div className="form-error" role="alert">{adminTransfersError}</div>}
            {adminTransfersLoading && <div className="empty-state">Cargando comprobantes…</div>}
            {!adminTransfersLoading && !adminTransfersError && adminTransfers.length === 0 && (
              <div className="empty-state">No hay comprobantes pendientes de revisión.</div>
            )}
            <section className="transfer-receipts-grid" aria-label="Comprobantes pendientes">
              {adminTransfers.map((receipt) => {
                const totalUsdCents = receipt.products.reduce(
                  (total, product) => total + (product.price === null ? 0 : Math.round(product.price * product.quantity * 100)),
                  0,
                )
                return (
                  <article className="transfer-receipt-card" key={receipt.id}>
                    <a className="transfer-receipt-image" href={receipt.imageUrl} target="_blank" rel="noreferrer">
                      <img src={receipt.imageUrl} alt={`Captura de transferencia del pedido ${receipt.tracking}`} />
                    </a>
                    <div className="transfer-receipt-details">
                      <div className="transfer-receipt-heading">
                        <div><span className="eyebrow">PEDIDO</span><h3>{receipt.tracking}</h3></div>
                        <strong>{formatPrice(totalUsdCents)} USD</strong>
                      </div>
                      <div className="transfer-expected-amount">
                        <div>
                          <span>Debió transferir</span>
                          <strong>{receipt.expectedTransferCents === null ? 'No disponible' : formatCupAmount(receipt.expectedTransferCents)}</strong>
                        </div>
                        <small>
                          {receipt.exchangeRateSource === 'saved'
                            ? `Tasa aplicada al enviarlo: 1 USD = ${formatCupAmount(Math.round((receipt.exchangeRate ?? 0) * 100))}`
                            : receipt.exchangeRateSource === 'current'
                              ? `Tasa actual; este comprobante no guarda su tasa original: 1 USD = ${formatCupAmount(Math.round((receipt.exchangeRate ?? 0) * 100))}`
                              : 'No se encontró una tasa de cambio disponible.'}
                        </small>
                      </div>
                      <div className="transfer-customer-details">
                        <div><span>Cliente</span><strong>{receipt.customer}</strong></div>
                        <div><span>Teléfono</span><strong>{receipt.customerPhone}</strong></div>
                        <div><span>Recogida</span><strong>{receipt.locality} · {receipt.pickupPoint}</strong></div>
                        <div><span>Enviado</span><strong>{new Date(receipt.submittedAt).toLocaleString('es-CU', { dateStyle: 'medium', timeStyle: 'short' })}</strong></div>
                      </div>
                      <div className="transfer-receipt-products">
                        {receipt.products.map((product, index) => (
                          <a href={product.link} target="_blank" rel="noreferrer" key={`${receipt.id}-${index}`}>
                            Producto {index + 1} × {product.quantity}
                          </a>
                        ))}
                      </div>
                      <div className="transfer-review-actions">
                        <button
                          className="secondary-button"
                          onClick={() => void reviewTransferReceipt(receipt, false)}
                          disabled={transferReviewBusyId !== null}
                        >
                          {transferReviewBusyId === receipt.id ? 'Revisando…' : 'Rechazar'}
                        </button>
                        <button
                          className="primary-button"
                          onClick={() => void reviewTransferReceipt(receipt, true)}
                          disabled={transferReviewBusyId !== null}
                        >
                          {transferReviewBusyId === receipt.id ? 'Revisando…' : 'Aprobar transferencia'}
                        </button>
                      </div>
                    </div>
                  </article>
                )
              })}
            </section>
          </div>
        )}

        {activeNav === 'Devoluciones' && (
          <div className="content">
            <section className="customers-toolbar">
              <div>
                <span className="section-kicker">REINTEGROS PENDIENTES</span>
                <h2>Devoluciones solicitadas</h2>
                <p>Transfiere el importe completo fuera de la app y luego registra el reintegro.</p>
              </div>
              <div className="customer-actions">
                <span>{adminRefunds.length} pendientes</span>
                <button className="primary-button" onClick={() => setAdminRefundsRefresh((current) => current + 1)} disabled={adminRefundsLoading}>
                  {adminRefundsLoading ? 'Actualizando…' : 'Actualizar devoluciones'}
                </button>
              </div>
            </section>
            {adminRefundsError && <div className="form-error" role="alert">{adminRefundsError}</div>}
            {adminRefundsLoading && <div className="empty-state">Cargando solicitudes de devolución…</div>}
            {!adminRefundsLoading && !adminRefundsError && adminRefunds.length === 0 && (
              <div className="empty-state">No hay solicitudes de devolución pendientes.</div>
            )}
            <section className="transfer-receipts-grid" aria-label="Devoluciones pendientes">
              {adminRefunds.map((refund) => (
                <article className="transfer-receipt-card" key={refund.id}>
                  <a className="transfer-receipt-image" href={refund.imageUrl} target="_blank" rel="noreferrer">
                    <img src={refund.imageUrl} alt={`Comprobante rechazado del pedido ${refund.tracking}`} />
                  </a>
                  <div className="transfer-receipt-details">
                    <div className="transfer-receipt-heading">
                      <div><span className="eyebrow">PEDIDO</span><h3>{refund.tracking}</h3></div>
                      <strong>{formatCupAmount(refund.amountCents)}</strong>
                    </div>
                    <div className="transfer-customer-details">
                      <div><span>Cliente</span><strong>{refund.customer}</strong></div>
                      <div><span>Teléfono de contacto</span><strong>{refund.customerPhone}</strong></div>
                      <div><span>Tarjeta para devolver</span><strong>{refund.destinationCard.replace(/(\d{4})(?=\d)/g, '$1 ')}</strong></div>
                      <div><span>Móvil para confirmar</span><strong>{refund.destinationPhone}</strong></div>
                      <div><span>Recogida</span><strong>{refund.locality} · {refund.pickupPoint}</strong></div>
                      <div><span>Solicitada</span><strong>{new Date(refund.requestedAt).toLocaleString('es-CU', { dateStyle: 'medium', timeStyle: 'short' })}</strong></div>
                    </div>
                    <p className="refund-manual-note">Devuelve el importe completo indicado a la tarjeta del cliente. Después de realizar la transferencia, marca la devolución como realizada.</p>
                    <div className="transfer-review-actions">
                      <button
                        className="primary-button"
                        onClick={() => void markTransferRefundComplete(refund)}
                        disabled={refundReviewBusyId !== null}
                      >
                        {refundReviewBusyId === refund.id ? 'Registrando…' : 'Marcar devolución realizada'}
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </section>
          </div>
        )}

        {activeNav === 'Clientes' && (
          <div className="content">
            <section className="customers-toolbar">
              <div>
                <span className="section-kicker">GESTIÓN DE CUENTAS</span>
                <h2>Clientes registrados</h2>
                <p>Información de las cuentas creadas. Las contraseñas nunca se muestran.</p>
              </div>
              <div className="customer-actions">
                <span>{adminCustomers.length} {adminCustomers.length === 1 ? 'cuenta' : 'cuentas'}</span>
                <button className="primary-button" onClick={() => setAdminCustomersRefresh((current) => current + 1)} disabled={adminCustomersLoading}>
                  {adminCustomersLoading ? 'Actualizando…' : 'Actualizar clientes'}
                </button>
              </div>
            </section>
            <section className="table-card customers-card">
              <table className="customers-table">
                <thead>
                  <tr><th>Nombre</th><th>Teléfono</th><th>Fecha de registro</th><th>Pedidos</th></tr>
                </thead>
                <tbody>
                  {adminCustomers.map((account) => (
                    <tr key={account.id}>
                      <td><strong>{account.fullName}</strong></td>
                      <td>{account.phone}</td>
                      <td>{new Date(account.createdAt).toLocaleDateString('es-CU', { dateStyle: 'medium' })}</td>
                      <td>{account.orderCount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {adminCustomersLoading && <div className="empty-state">Cargando cuentas de clientes…</div>}
              {adminCustomersError && <div className="form-error" role="alert">{adminCustomersError}</div>}
              {!adminCustomersLoading && !adminCustomersError && adminCustomers.length === 0 && (
                <div className="empty-state">Todavía no hay cuentas de clientes registradas.</div>
              )}
            </section>
          </div>
        )}

        {activeNav === 'Configuración' && (
          <div className="content">
            <section className="settings-card">
              <div className="settings-heading">
                <span className="section-kicker">PAGOS DE PEDIDOS</span>
                <h2>Datos de transferencia</h2>
                <p>Estos datos se muestran a clientes autenticados antes de confirmar el pedido. La tasa convierte USD a CUP; el 30% del servicio se cobra al entregar.</p>
              </div>
              {paymentSettingsLoading && <div className="profile-message">Cargando configuración…</div>}
              <form className="payment-settings-form" onSubmit={savePaymentSettings}>
                <label>Número de tarjeta CUP<input autoComplete="off" inputMode="numeric" value={paymentSettingsForm.cardNumber} onChange={(event) => setPaymentSettingsForm((current) => ({ ...current, cardNumber: event.target.value }))} placeholder="16 dígitos de la tarjeta" maxLength={23} required /></label>
                <label>Teléfono cubano para confirmar<input type="tel" autoComplete="tel" inputMode="tel" value={paymentSettingsForm.phoneNumber} onChange={(event) => setPaymentSettingsForm((current) => ({ ...current, phoneNumber: event.target.value }))} placeholder="Ej. 50040143" required /></label>
                <label>Tasa de cambio (CUP por 1 USD)<input type="number" inputMode="decimal" min="0.01" max="1000000" step="0.01" value={paymentSettingsForm.exchangeRate} onChange={(event) => setPaymentSettingsForm((current) => ({ ...current, exchangeRate: event.target.value }))} required /></label>
                {paymentSettingsError && <div className="form-error" role="alert">{paymentSettingsError}</div>}
                {paymentSettingsMessage && <div className="settings-success" role="status">{paymentSettingsMessage}</div>}
                <div className="settings-actions"><button className="primary-button" type="submit" disabled={paymentSettingsLoading || paymentSettingsSaving}>{paymentSettingsSaving ? 'Guardando…' : 'Guardar datos de pago'}</button></div>
              </form>
            </section>
          </div>
        )}
      </main>

      {showPointModal && (
        <div className="modal-backdrop" onMouseDown={() => setShowPointModal(false)}>
          <form className="modal" onSubmit={createPoint} onMouseDown={(event) => event.stopPropagation()}>
            <div className="modal-header"><div><span className="eyebrow">NUEVO PUNTO</span><h2>Registrar punto de recogida</h2></div><button type="button" className="icon-button" onClick={() => setShowPointModal(false)}><X size={19} /></button></div>
            <label>Nombre del punto<input name="name" required placeholder="Ej. Punto..." /></label>
            <label>Localidad<select name="locality" required><option value="all">Todas: Chaparra, Puerto Padre, Delicia y Lora</option><option value="Chaparra">Chaparra</option><option value="Puerto Padre">Puerto Padre</option><option value="Delicia">Delicia</option><option value="Lora">Lora</option></select></label>
            <label>Dirección<input name="address" required placeholder="Dirección física" /></label>
            <label>Horario<input name="hours" required placeholder="Lun–Vie, 9:00–22:00; cerrado fines de semana" /></label>
            <div className="modal-actions"><button type="button" className="secondary-button" onClick={() => setShowPointModal(false)}>Cancelar</button><button className="primary-button" type="submit">Crear punto</button></div>
          </form>
        </div>
      )}

      {showVerifyModal && selectedPackage && (
        <div className="modal-backdrop" onMouseDown={() => setShowVerifyModal(false)}>
          <div className="modal verify-modal" onMouseDown={(event) => event.stopPropagation()}>
            <div className="modal-header"><div><span className="eyebrow">VERIFICACIÓN</span><h2>Confirmar recogida</h2></div><button className="icon-button" onClick={() => setShowVerifyModal(false)}><X size={19} /></button></div>
            <p className="verify-copy">Ingrese el código privado proporcionado por el cliente para <strong>{selectedPackage.tracking}</strong>.</p>
            <label>Código de recogida<input className="code-input" value={verifyCode} onChange={(event) => { setVerifyCode(event.target.value); setVerifyError('') }} placeholder="••••••" autoComplete="off" /></label>
            {verifyError && <div className="form-error">{verifyError}</div>}
            <div className="modal-actions"><button className="secondary-button" onClick={() => setShowVerifyModal(false)}>Cancelar</button><button className="verify-button" onClick={verifyDelivery} disabled={statusSaving}><ClipboardCheck size={18} /> {statusSaving ? 'Guardando…' : 'Confirmar entrega'}</button></div>
          </div>
        </div>
      )}

      {showDeleteOrderModal && selectedPackage && (
        <div className="modal-backdrop" onMouseDown={() => {
          if (!deleteOrderBusy) setShowDeleteOrderModal(false)
        }}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="delete-order-title" onMouseDown={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <div><span className="eyebrow">ELIMINAR PEDIDO</span><h2 id="delete-order-title">¿Eliminar este pedido?</h2></div>
              <button type="button" className="icon-button" aria-label="Cerrar" disabled={deleteOrderBusy} onClick={() => setShowDeleteOrderModal(false)}><X size={19} /></button>
            </div>
            <p className="verify-copy">
              Se eliminará el pedido <strong>{selectedPackage.tracking}</strong> de {selectedPackage.customer}. Esta acción no se puede deshacer.
            </p>
            {deleteOrderError && <div className="form-error" role="alert">{deleteOrderError}</div>}
            <div className="modal-actions">
              <button type="button" className="secondary-button" disabled={deleteOrderBusy} onClick={() => setShowDeleteOrderModal(false)}>Cancelar</button>
              <button type="button" className="delete-order-button" disabled={deleteOrderBusy} onClick={deleteSelectedOrder}>
                {deleteOrderBusy ? 'Eliminando…' : 'Sí, eliminar pedido'}
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
      {showLogin && <AdminLoginModal onClose={() => setShowLogin(false)} onLogin={loginAdmin} error={loginError} busy={loginBusy} />}
    </div>
  )
}

function CustomerAuthModal({
  mode,
  onModeChange,
  onClose,
  onSuccess,
}: {
  mode: 'register' | 'login'
  onModeChange: (mode: 'register' | 'login') => void
  onClose: () => void
  onSuccess: (customer: Customer) => void
}) {
  const [fullName, setFullName] = useState('')
  const [phone, setPhone] = useState('')
  const [password, setPassword] = useState('')
  const [passwordConfirmation, setPasswordConfirmation] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError('')
    const normalizedPhone = toE164Phone(phone)
    if (!/^\+[1-9]\d{6,14}$/.test(normalizedPhone)) {
      setError('Escribe un teléfono válido con su código de país.')
      return
    }
    if (mode === 'register') {
      if (fullName.trim().split(/\s+/).length < 2) {
        setError('Escribe tu nombre y apellidos.')
        return
      }
      if (password.length < 8) {
        setError('La contraseña debe tener al menos 8 caracteres.')
        return
      }
      if (password !== passwordConfirmation) {
        setError('Las contraseñas no coinciden.')
        return
      }
    }

    setBusy(true)
    try {
      const authResult = mode === 'register'
        ? await supabase.auth.signUp({
          email: phoneToAuthEmail(normalizedPhone),
          password,
          options: {
            data: {
              full_name: fullName.trim().replace(/\s+/g, ' '),
              contact_phone: normalizedPhone,
            },
          },
        })
        : await supabase.auth.signInWithPassword({
          email: phoneToAuthEmail(normalizedPhone),
          password,
        })
      if (authResult.error) {
        const message = authResult.error.message.toLowerCase()
        if (mode === 'login') {
          setError(message.includes('failed to fetch') || message.includes('network')
            ? `No se pudo conectar con Supabase Auth: ${authResult.error.message}`
            : 'Teléfono o contraseña incorrectos.')
        } else if (message.includes('email signups are disabled')) {
          setError('El proveedor interno de autenticación está deshabilitado. Habilita Email en Authentication > Sign In / Providers.')
        } else if (message.includes('already registered') || message.includes('already been registered')) {
          setError('Ya existe una cuenta con ese teléfono. Inicia sesión.')
        } else {
          setError(`No se pudo crear la cuenta: ${authResult.error.message}`)
        }
        return
      }
      if (!authResult.data.session) {
        setError('Supabase no inició la sesión. Habilita Email y desactiva Confirm email en Authentication > Sign In / Providers.')
        return
      }
      const nextCustomer = authResult.data.user
        ? customerFromAuthUser(authResult.data.user)
        : null
      if (!nextCustomer) {
        setError('La cuenta no contiene un nombre y un teléfono válidos.')
        return
      }
      onSuccess(nextCustomer)
    } catch (cause: unknown) {
      const message = getErrorMessage(cause)
      console.error('Falló la autenticación del cliente:', message || 'Error sin mensaje.')
      setError(message || 'No se pudo conectar con Supabase Auth. Revisa la conexión e inténtalo de nuevo.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <form className="modal login-modal customer-auth-modal" onSubmit={submit} onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-header">
          <div><span className="eyebrow">CUENTA FASHIONSHOP</span><h2>{mode === 'register' ? 'Crea tu cuenta' : 'Inicia sesión'}</h2></div>
          <button type="button" className="icon-button" aria-label="Cerrar" onClick={onClose}><X size={19} /></button>
        </div>
        <p className="verify-copy">{mode === 'register' ? 'Regístrate para solicitar pedidos y consultar su avance desde tu perfil.' : 'Entra con tu teléfono y contraseña para ver tus pedidos.'}</p>
        {mode === 'register' && <label>Nombre y apellidos<input autoComplete="name" value={fullName} onChange={(event) => setFullName(event.target.value)} required /></label>}
        <label>Número de teléfono<input type="tel" inputMode="tel" autoComplete="tel" value={phone} onChange={(event) => setPhone(event.target.value)} required /></label>
        <label>Contraseña<input type="password" autoComplete={mode === 'register' ? 'new-password' : 'current-password'} value={password} onChange={(event) => setPassword(event.target.value)} minLength={8} required /></label>
        {mode === 'register' && <label>Repite la contraseña<input type="password" autoComplete="new-password" value={passwordConfirmation} onChange={(event) => setPasswordConfirmation(event.target.value)} minLength={8} required /></label>}
        {error && <div className="form-error" role="alert">{error}</div>}
        <div className="modal-actions"><button type="button" className="secondary-button" onClick={onClose}>Cancelar</button><button className="primary-button" type="submit" disabled={busy}>{busy ? 'Un momento…' : mode === 'register' ? 'Registrarme' : 'Iniciar sesión'}</button></div>
        <p className="auth-switch">
          {mode === 'register' ? '¿Ya tienes cuenta?' : '¿Aún no tienes cuenta?'}
          <button type="button" onClick={() => { setError(''); onModeChange(mode === 'register' ? 'login' : 'register') }}>{mode === 'register' ? 'Iniciar sesión' : 'Crear cuenta'}</button>
        </p>
      </form>
    </div>
  )
}

function CustomerProfile({ customer, onBack, onLogout }: { customer: Customer; onBack: () => void; onLogout: () => void }) {
  const [profile, setProfile] = useState<{ customer: Customer; orders: CustomerOrder[] } | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [profileRefresh, setProfileRefresh] = useState(0)
  const [resubmissionFiles, setResubmissionFiles] = useState<Record<string, File | undefined>>({})
  const [resubmissionErrors, setResubmissionErrors] = useState<Record<string, string>>({})
  const [resubmissionBusyId, setResubmissionBusyId] = useState<string | null>(null)
  const [resubmissionMessage, setResubmissionMessage] = useState('')
  const [rejectedReceiptActions, setRejectedReceiptActions] = useState<Record<string, 'receipt' | 'refund' | undefined>>({})
  const [refundRequestForms, setRefundRequestForms] = useState<Record<string, CustomerRefundForm>>({})
  const [refundRequestErrors, setRefundRequestErrors] = useState<Record<string, string>>({})
  const [refundRequestBusyId, setRefundRequestBusyId] = useState<string | null>(null)
  const [refundRequestMessage, setRefundRequestMessage] = useState('')
  const [refundSeenErrors, setRefundSeenErrors] = useState<Record<string, string>>({})
  const [refundSeenBusyIds, setRefundSeenBusyIds] = useState<Record<string, boolean>>({})
  const refundSeenInFlight = useRef(new Set<string>())
  const [exchangeRate, setExchangeRate] = useState<number | null>(null)
  const [exchangeRateError, setExchangeRateError] = useState('')
  const [exchangeRateLoading, setExchangeRateLoading] = useState(true)

  useEffect(() => {
    let active = true
    async function loadProfile() {
        try {
          const { data, error: queryError } = await supabase
            .from('customer_orders')
            .select('id, tracking, links, prices, quantities, product_details, locality, pickup_point, status, created_at, delivery_date')
            .order('created_at', { ascending: false })
          if (queryError) throw queryError

          const receiptsByOrder = new Map<string, CustomerTransferReceipt>()
          const refundsByOrder = new Map<string, CustomerTransferRefund>()
          if (data?.length) {
            const { data: receiptRows, error: receiptError } = await supabase
              .from('transfer_receipts')
              .select('id, order_id, status, rejection_reason, created_at, exchange_rate')
              .in('order_id', data.map((row) => row.id))
              .order('created_at', { ascending: false })
            if (receiptError) throw receiptError
            for (const receipt of receiptRows || []) {
              if (!receiptsByOrder.has(receipt.order_id)) {
                if (!['pendiente', 'aprobado', 'rechazado'].includes(receipt.status)) {
                  throw new Error('Supabase devolvió el estado de un comprobante no válido.')
                }
                receiptsByOrder.set(receipt.order_id, {
                  id: receipt.id,
                  status: receipt.status,
                  rejectionReason: receipt.rejection_reason,
                  createdAt: receipt.created_at,
                  exchangeRate: receipt.exchange_rate === null ? null : Number(receipt.exchange_rate),
                })
              }
            }

            const { data: refundRows, error: refundError } = await supabase
              .from('transfer_refund_requests')
              .select('id, order_id, amount_cup, status, created_at, refunded_at, customer_seen_at')
              .in('order_id', data.map((row) => row.id))
            if (refundError) throw refundError
            for (const refund of refundRows || []) {
              const amountCents = Math.round(Number(refund.amount_cup) * 100)
              if (
                !['pendiente', 'devuelto'].includes(refund.status)
                || !Number.isSafeInteger(amountCents)
                || amountCents <= 0
                || (refund.customer_seen_at !== null && (
                  typeof refund.customer_seen_at !== 'string'
                  || Number.isNaN(new Date(refund.customer_seen_at).getTime())
                ))
              ) {
                throw new Error('Supabase devolvió los datos de una devolución no válidos.')
              }
              refundsByOrder.set(refund.order_id, {
                id: refund.id,
                status: refund.status,
                amountCents,
                createdAt: refund.created_at,
                refundedAt: refund.refunded_at,
                customerSeenAt: refund.customer_seen_at,
              })
            }
          }

          const orders = await Promise.all((data || []).map(async (row) => {
            let pickupCode: string | undefined
            if (row.status === 'Disponible para recoger') {
              const result = await supabase.rpc('get_customer_pickup_code', { order_id: row.id })
              if (result.error) throw result.error
              if (typeof result.data === 'string') pickupCode = result.data
            }
            return {
              id: row.id,
              tracking: row.tracking,
              products: mapOrderProducts(row.links, row.prices, row.product_details, row.quantities),
              locality: row.locality,
              pickupPoint: row.pickup_point,
              status: row.status,
              createdAt: row.created_at,
              deliveryDate: row.delivery_date,
              ...(receiptsByOrder.get(row.id) ? { transferReceipt: receiptsByOrder.get(row.id) } : {}),
              ...(refundsByOrder.get(row.id) ? { transferRefund: refundsByOrder.get(row.id) } : {}),
              ...(pickupCode ? { pickupCode } : {}),
            }
          }))
          if (active) setProfile({ customer, orders })
        } catch (cause: unknown) {
          if (active) setError(getCustomerOrderError(cause) || 'No se pudo cargar el perfil.')
        } finally {
          if (active) setLoading(false)
        }
    }

    void loadProfile()
    return () => { active = false }
  }, [customer, profileRefresh])

  const markRefundNotificationSeen = useCallback(async (refundId: string) => {
    if (refundSeenInFlight.current.has(refundId)) return
    refundSeenInFlight.current.add(refundId)
    setRefundSeenBusyIds((current) => ({ ...current, [refundId]: true }))
    setRefundSeenErrors((current) => ({ ...current, [refundId]: '' }))
    try {
      const { error: seenError } = await supabase.rpc('customer_mark_transfer_refund_seen', {
        p_refund_id: refundId,
      })
      if (seenError) throw seenError
      setProfile((current) => current ? {
        ...current,
        orders: current.orders.map((order) => order.transferRefund?.id === refundId
          ? {
              ...order,
              transferRefund: { ...order.transferRefund, customerSeenAt: new Date().toISOString() },
            }
          : order),
      } : current)
    } catch (cause: unknown) {
      setRefundSeenErrors((current) => ({
        ...current,
        [refundId]: getCustomerOrderError(cause) || 'No se pudo marcar la notificación como vista.',
      }))
    } finally {
      refundSeenInFlight.current.delete(refundId)
      setRefundSeenBusyIds((current) => ({ ...current, [refundId]: false }))
    }
  }, [])

  useEffect(() => {
    const notifications = document.querySelectorAll<HTMLElement>('[data-refund-notification-id]')
    if (notifications.length === 0) return

    if (typeof IntersectionObserver === 'undefined') {
      notifications.forEach((element) => {
        const refundId = element.dataset.refundNotificationId
        if (refundId) void markRefundNotificationSeen(refundId)
      })
      return
    }

    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting || entry.intersectionRatio < 0.25) return
        const refundId = (entry.target as HTMLElement).dataset.refundNotificationId
        if (refundId) void markRefundNotificationSeen(refundId)
      })
    }, { threshold: 0.25 })

    notifications.forEach((element) => observer.observe(element))
    return () => observer.disconnect()
  }, [profile?.orders, markRefundNotificationSeen])

  const resubmitTransferReceipt = async (order: CustomerOrder) => {
    const file = resubmissionFiles[order.id]
    if (!file) {
      setResubmissionErrors((current) => ({ ...current, [order.id]: 'Selecciona la nueva captura antes de enviarla.' }))
      return
    }
    setResubmissionBusyId(order.id)
    setResubmissionErrors((current) => ({ ...current, [order.id]: '' }))
    setResubmissionMessage('')
    try {
      const path = await uploadTransferImage(customer.id, order.id, file)
      const { error: submitError } = await supabase.rpc('customer_resubmit_transfer_receipt', {
        p_order_id: order.id,
        p_storage_path: path,
      })
      if (submitError) throw submitError
      setResubmissionFiles((current) => ({ ...current, [order.id]: undefined }))
      setResubmissionMessage(`El nuevo comprobante de ${order.tracking} fue enviado y está pendiente de aprobación.`)
      setProfileRefresh((current) => current + 1)
    } catch (cause: unknown) {
      setResubmissionErrors((current) => ({
        ...current,
        [order.id]: getCustomerOrderError(cause) || 'No se pudo enviar el nuevo comprobante.',
      }))
    } finally {
      setResubmissionBusyId(null)
    }
  }

  const requestTransferRefund = async (order: CustomerOrder) => {
    const form = refundRequestForms[order.id]
    const cardNumber = form?.cardNumber.replace(/\D/g, '') ?? ''
    let phoneDigits = form?.phoneNumber.replace(/\D/g, '') ?? ''
    if (phoneDigits.length === 10 && phoneDigits.startsWith('53')) phoneDigits = phoneDigits.slice(2)
    if (!/^\d{16}$/.test(cardNumber)) {
      setRefundRequestErrors((current) => ({ ...current, [order.id]: 'Introduce los 16 dígitos de la tarjeta donde recibirás la devolución.' }))
      return
    }
    if (!/^\d{8}$/.test(phoneDigits)) {
      setRefundRequestErrors((current) => ({ ...current, [order.id]: 'Introduce un teléfono cubano válido de 8 dígitos.' }))
      return
    }

    setRefundRequestBusyId(order.id)
    setRefundRequestErrors((current) => ({ ...current, [order.id]: '' }))
    setRefundRequestMessage('')
    try {
      const { error: requestError } = await supabase.rpc('customer_request_transfer_refund', {
        p_order_id: order.id,
        p_card_number: cardNumber,
        p_phone_number: `+53${phoneDigits}`,
      })
      if (requestError) throw requestError
      setRefundRequestMessage(`La devolución completa del pedido ${order.tracking} fue solicitada y está pendiente de gestión.`)
      setProfileRefresh((current) => current + 1)
    } catch (cause: unknown) {
      setRefundRequestErrors((current) => ({
        ...current,
        [order.id]: getCustomerOrderError(cause) || 'No se pudo enviar la solicitud de devolución.',
      }))
    } finally {
      setRefundRequestBusyId(null)
    }
  }

  useEffect(() => {
    let active = true
    async function loadExchangeRate() {
      setExchangeRateLoading(true)
      setExchangeRateError('')
      try {
        const { data, error: settingsError } = await supabase.rpc('get_customer_payment_settings')
        if (settingsError) throw settingsError
        if (!Array.isArray(data) || data.length === 0) {
          throw new Error('El administrador todavía no ha configurado la tasa de cambio.')
        }
        const settings = mapPaymentSettings(data[0])
        if (active) setExchangeRate(settings.exchangeRate)
      } catch (cause: unknown) {
        if (active) {
          setExchangeRateError(getPaymentSettingsError(cause) || 'No se pudo cargar la tasa de cambio actual.')
        }
      } finally {
        if (active) setExchangeRateLoading(false)
      }
    }

    void loadExchangeRate()
    return () => { active = false }
  }, [customer.id])

  const profileCustomer = profile?.customer ?? customer

  return (
    <div className="profile-page">
      <header className="site-header">
        <a className="site-brand" href="#inicio" onClick={(event) => { event.preventDefault(); onBack() }}><span className="site-brand-mark"><Package size={20} /></span><span>FashionShop</span></a>
        <nav className="profile-nav"><button onClick={onBack}>Página principal</button><button onClick={onLogout}>Cerrar sesión</button></nav>
      </header>
      <main className="profile-content">
        <div className="profile-heading"><span className="section-kicker">TU CUENTA FASHIONSHOP</span><h1>Hola, {profileCustomer.fullName.split(' ')[0]}</h1><p>Consulta tu información y sigue tus pedidos desde aquí.</p></div>
        <section className="account-card">
          <div className="account-card-icon"><Users size={21} /></div>
          <div className="account-details">
            <span className="eyebrow">INFORMACIÓN PERSONAL</span>
            <div className="account-detail"><span>Nombre completo</span><strong>{profileCustomer.fullName}</strong></div>
            <div className="account-detail"><span>Teléfono de contacto</span><strong>{profileCustomer.phone}</strong></div>
            <div className="account-detail"><span>Miembro desde</span><strong>{new Date(profileCustomer.createdAt).toLocaleDateString('es-CU', { dateStyle: 'medium' })}</strong></div>
          </div>
        </section>
        <section className="customer-orders">
          <div className="orders-heading"><div><span className="section-kicker">HISTORIAL</span><h2>Mis pedidos</h2></div><span>{profile?.orders.length ?? 0} {(profile?.orders.length ?? 0) === 1 ? 'pedido' : 'pedidos'}</span></div>
          <div className="profile-exchange-rate" aria-live="polite">
            {exchangeRateLoading
              ? <span>Consultando la tasa de cambio actual…</span>
              : exchangeRate !== null
                ? <><span>Tasa actual</span><strong>1 USD = {formatCupAmount(Math.round(exchangeRate * 100))}</strong></>
                : <span className="profile-error" role="alert">{exchangeRateError}</span>}
          </div>
          {loading && <div className="profile-message">Cargando tus pedidos…</div>}
          {error && <div className="profile-message profile-error" role="alert">{error}</div>}
          {resubmissionMessage && <div className="profile-message" role="status">{resubmissionMessage}</div>}
          {refundRequestMessage && <div className="profile-message" role="status">{refundRequestMessage}</div>}
          {profile?.orders
            .filter((order) => order.transferRefund?.status === 'devuelto' && !order.transferRefund.customerSeenAt)
            .map((order) => {
              const refund = order.transferRefund
              if (!refund) return null
              return (
                <div
                  className="transfer-refund-notification"
                  data-refund-notification-id={refund.id}
                  key={refund.id}
                  role="status"
                >
                  <strong>Tu devolución fue realizada</strong>
                  <span>El reintegro completo de {formatCupAmount(refund.amountCents)} para el pedido {order.tracking} ya fue registrado.</span>
                  {refundSeenErrors[refund.id] && (
                    <>
                      <span className="refund-notification-error" role="alert">{refundSeenErrors[refund.id]}</span>
                      <button
                        type="button"
                        onClick={() => void markRefundNotificationSeen(refund.id)}
                        disabled={refundSeenBusyIds[refund.id]}
                      >
                        {refundSeenBusyIds[refund.id] ? 'Guardando…' : 'Reintentar'}
                      </button>
                    </>
                  )}
                </div>
              )
            })}
          {!loading && !error && profile?.orders.length === 0 && (
            <div className="no-orders"><Package size={26} /><h3>Aún no tienes pedidos</h3><p>Cuando realices un pedido, aquí podrás consultar sus enlaces, destino y estado.</p><button className="hero-primary" onClick={onBack}>Volver e iniciar un pedido <ArrowRight size={16} /></button></div>
          )}
          {profile?.orders.map((order) => {
            const hasAllPrices = order.products.length > 0
              && order.products.every((product) => product.price !== null && Number.isFinite(product.price))
            const orderUsdCents = order.products.reduce(
              (total, product) => total + (product.price === null ? 0 : Math.round(product.price * product.quantity * 100)),
              0,
            )
            const orderCupCents = exchangeRate === null
              ? null
              : order.products.reduce(
                (total, product) => total + (product.price === null ? 0 : Math.round(Math.round(product.price * product.quantity * 100) * exchangeRate)),
                0,
              )
            const orderServiceUsdCents = order.products.reduce(
              (total, product) => total + (product.price === null ? 0 : calculatePriceBreakdown(product.price * product.quantity).markupCents),
              0,
            )
            const orderServiceCupCents = exchangeRate === null
              ? null
              : order.products.reduce(
                (total, product) => total + (product.price === null ? 0 : Math.round(calculatePriceBreakdown(product.price * product.quantity).markupCents * exchangeRate)),
                0,
              )
            const orderFinalCupCents = exchangeRate === null
              ? null
              : order.products.reduce(
                (total, product) => total + (product.price === null ? 0 : Math.round(calculatePriceBreakdown(product.price * product.quantity).finalCents * exchangeRate)),
                0,
              )
            const orderFinalUsdCents = orderUsdCents + orderServiceUsdCents
            const refundAmountCents = order.transferReceipt
              ? calculateTransferAmountCents(order.products, order.transferReceipt.exchangeRate ?? exchangeRate)
              : null
            const currencyValue = (usdCents: number, cupCents: number | null) => (
              hasAllPrices && cupCents !== null
                ? `${formatPrice(usdCents)} USD = ${formatCupAmount(cupCents)}`
                : 'No disponible para este pedido'
            )

            return (
              <article className="customer-order-card" key={order.id}>
                <div className="customer-order-top">
                  <div><span className="eyebrow">CÓDIGO DE SEGUIMIENTO</span><h3>{order.tracking}</h3></div>
                  <StatusBadge status={order.status} />
                </div>
                <div className="customer-order-meta">
                  <div><span>Localidad</span><strong>{order.locality}</strong></div>
                  <div><span>Punto de recogida</span><strong>{order.pickupPoint}</strong></div>
                  <div><span>Fecha del pedido</span><strong>{new Date(order.createdAt).toLocaleDateString('es-CU', { dateStyle: 'medium' })}</strong></div>
                </div>
                {order.transferReceipt?.status === 'pendiente' && (
                  <div className="transfer-customer-status" role="status">
                    Tu captura está pendiente de aprobación. El pedido pasará a Pendiente de compra cuando un administrador la apruebe.
                  </div>
                )}
                {order.transferRefund?.status === 'pendiente' && (
                  <div className="transfer-refund-status" role="status">
                    <strong>Devolución solicitada</strong>
                    <span>Importe completo: {formatCupAmount(order.transferRefund.amountCents)}. Está pendiente de que administración realice el reintegro.</span>
                  </div>
                )}
                {order.transferReceipt?.status === 'rechazado' && !order.transferRefund && (
                  <div className="transfer-resubmit">
                    <div className="transfer-customer-status rejected" role="status">
                      {order.transferReceipt.rejectionReason || 'El comprobante fue rechazado.'} Elige si quieres enviar otra captura o solicitar la devolución completa.
                    </div>
                    <div className="refund-choice-actions">
                      <button type="button" className="secondary-button" onClick={() => setRejectedReceiptActions((current) => ({ ...current, [order.id]: 'receipt' }))}>
                        Enviar otra captura
                      </button>
                      <button type="button" className="primary-button" onClick={() => setRejectedReceiptActions((current) => ({ ...current, [order.id]: 'refund' }))}>
                        Solicitar devolución
                      </button>
                    </div>
                    {rejectedReceiptActions[order.id] === 'receipt' && (
                      <div className="refund-choice-form">
                        <label className="receipt-file-label" htmlFor={`receipt-resubmit-${order.id}`}>
                          Captura nueva (JPG, PNG o WebP; máximo 10 MB)
                          <input
                            id={`receipt-resubmit-${order.id}`}
                            type="file"
                            accept="image/jpeg,image/png,image/webp"
                            onChange={(event) => {
                              const file = event.target.files?.[0]
                              if (!file) return
                              try {
                                validateTransferImage(file)
                                setResubmissionFiles((current) => ({ ...current, [order.id]: file }))
                                setResubmissionErrors((current) => ({ ...current, [order.id]: '' }))
                              } catch (cause: unknown) {
                                setResubmissionFiles((current) => ({ ...current, [order.id]: undefined }))
                                setResubmissionErrors((current) => ({ ...current, [order.id]: getErrorMessage(cause) || 'La imagen no es válida.' }))
                                event.currentTarget.value = ''
                              }
                            }}
                          />
                        </label>
                        {resubmissionFiles[order.id] && <span className="receipt-file-name">{resubmissionFiles[order.id]?.name}</span>}
                        {resubmissionErrors[order.id] && <div className="form-error" role="alert">{resubmissionErrors[order.id]}</div>}
                        <button className="primary-button" type="button" onClick={() => void resubmitTransferReceipt(order)} disabled={resubmissionBusyId !== null}>
                          {resubmissionBusyId === order.id ? 'Enviando…' : 'Enviar nuevo comprobante'}
                        </button>
                      </div>
                    )}
                    {rejectedReceiptActions[order.id] === 'refund' && (
                      <div className="refund-choice-form">
                        <p className="verify-copy">
                          Solicita la devolución completa a la tarjeta indicada. Importe calculado: {refundAmountCents === null ? 'lo confirmará administración' : formatCupAmount(refundAmountCents)}.
                        </p>
                        <label>
                          Número de tarjeta para recibir la devolución
                          <input
                            inputMode="numeric"
                            autoComplete="off"
                            maxLength={19}
                            value={refundRequestForms[order.id]?.cardNumber ?? ''}
                            onChange={(event) => setRefundRequestForms((current) => ({
                              ...current,
                              [order.id]: { ...current[order.id], cardNumber: event.target.value.replace(/\D/g, '').slice(0, 16), phoneNumber: current[order.id]?.phoneNumber ?? '' },
                            }))}
                            placeholder="16 dígitos"
                          />
                        </label>
                        <label>
                          Teléfono cubano para confirmar
                          <input
                            type="tel"
                            inputMode="tel"
                            autoComplete="tel"
                            maxLength={13}
                            value={refundRequestForms[order.id]?.phoneNumber ?? ''}
                            onChange={(event) => setRefundRequestForms((current) => ({
                              ...current,
                              [order.id]: { ...current[order.id], phoneNumber: event.target.value, cardNumber: current[order.id]?.cardNumber ?? '' },
                            }))}
                            placeholder="+53 50000000"
                          />
                        </label>
                        {refundRequestErrors[order.id] && <div className="form-error" role="alert">{refundRequestErrors[order.id]}</div>}
                        <p className="refund-manual-note">La devolución se realizará manualmente por administración. La solicitud quedará pendiente hasta registrar el reintegro total.</p>
                        <div className="refund-choice-actions">
                          <button type="button" className="secondary-button" onClick={() => setRejectedReceiptActions((current) => ({ ...current, [order.id]: undefined }))}>Cancelar</button>
                          <button className="primary-button" type="button" onClick={() => void requestTransferRefund(order)} disabled={refundRequestBusyId !== null}>
                            {refundRequestBusyId === order.id ? 'Enviando…' : 'Confirmar devolución completa'}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
                {exchangeRate !== null && (
                  <div className="customer-order-currency">
                    <div>
                      <span>Valor de los productos</span>
                      <strong>{currencyValue(orderUsdCents, orderCupCents)}</strong>
                    </div>
                    <div>
                      <span>30% de servicio al entregar</span>
                      <strong>{currencyValue(orderServiceUsdCents, orderServiceCupCents)}</strong>
                    </div>
                    <div>
                      <span>Total del pedido</span>
                      <strong>{currencyValue(orderFinalUsdCents, orderFinalCupCents)}</strong>
                    </div>
                    <small>Calculado con la tasa actual de {formatCupAmount(Math.round(exchangeRate * 100))}. El valor de los productos se transfiere antes; el 30% se paga al entregar.</small>
                  </div>
                )}
                <div className="customer-order-links">
                  <span>Productos de Shein</span>
                  {order.products.map((product, index) => (
                    <div className="customer-order-product" key={`${order.id}-${index}`}>
                      <div className="customer-order-product-info">
                        <a href={product.link} target="_blank" rel="noreferrer">Ver producto {index + 1} · Cantidad: {product.quantity} <ArrowRight size={13} /></a>
                        {product.details && <span className="product-details">{product.details}</span>}
                      </div>
                      {product.price !== null && (
                        <strong>
                          Shein {formatPrice(calculatePriceBreakdown(product.price * product.quantity).baseCents)}
                          {' · Servicio al entregar '}
                          {formatPrice(calculatePriceBreakdown(product.price * product.quantity).markupCents)}
                        </strong>
                      )}
                    </div>
                  ))}
                </div>
                {order.status === 'Disponible para recoger' && order.pickupCode && <div className="pickup-code-card"><span>Tu código privado de recogida</span><strong>{order.pickupCode}</strong></div>}
              </article>
            )
          })}
        </section>
      </main>
      <footer className="site-footer"><a className="site-brand footer-brand" href="#inicio" onClick={(event) => { event.preventDefault(); onBack() }}><span className="site-brand-mark"><Package size={18} /></span><span>FashionShop</span></a><span>Recogida autorizada en Jesus Menendez</span></footer>
    </div>
  )
}

function AdminLoginModal({
  onClose,
  onLogin,
  error,
  busy,
}: {
  onClose: () => void
  onLogin: (username: string, password: string) => Promise<void>
  error: string
  busy: boolean
}) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')

  const submitLogin = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void onLogin(username, password)
  }

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <form className="modal login-modal" onSubmit={submitLogin} onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-header"><div><span className="eyebrow">ACCESO RESTRINGIDO</span><h2>Panel de administración</h2></div><button type="button" className="icon-button" aria-label="Cerrar" onClick={onClose}><X size={19} /></button></div>
        <p className="verify-copy">Inicia sesión con las credenciales de administrador.</p>
        <label>Usuario<input autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} required /></label>
        <label>Contraseña<input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required /></label>
        {error && <div className="form-error" role="alert">{error}</div>}
        <div className="modal-actions"><button type="button" className="secondary-button" onClick={onClose}>Cancelar</button><button className="primary-button" type="submit" disabled={busy}>{busy ? 'Verificando…' : 'Iniciar sesión'}</button></div>
      </form>
    </div>
  )
}

function HomePage({
  points,
  customer,
  onOpenProfile,
  onCustomerAuthenticated,
  onOrderCreated,
}: {
  points: PickupPoint[]
  customer: Customer | null
  onOpenProfile: () => void
  onCustomerAuthenticated: (customer: Customer) => void
  onOrderCreated: () => void
}) {
  const [orderOpen, setOrderOpen] = useState(false)
  const [customerAuthOpen, setCustomerAuthOpen] = useState(false)
  const [customerAuthMode, setCustomerAuthMode] = useState<'register' | 'login'>('register')
  const [installPrompt, setInstallPrompt] = useState<InstallPromptEvent | null>(null)
  const [pendingOrder, setPendingOrder] = useState(false)
  const [orderStep, setOrderStep] = useState<1 | 2 | 3 | 4>(1)
  const [locality, setLocality] = useState<Locality | ''>('')
  const [pointId, setPointId] = useState('')
  const [orderProducts, setOrderProducts] = useState<OrderProductInput[]>([{ link: '', price: '', quantity: '1', details: '', detailsOpen: false }])
  const [paymentSettings, setPaymentSettings] = useState<PaymentSettings | null>(null)
  const [paymentSettingsLoading, setPaymentSettingsLoading] = useState(false)
  const [receiptFile, setReceiptFile] = useState<File | null>(null)
  const [savingOrder, setSavingOrder] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [linkError, setLinkError] = useState('')
  const activePoints = points.filter((point) => point.active)
  const availablePoints = activePoints.filter((point) => point.localities.includes(locality as Locality))
  const selectedPickupPoint = activePoints.find((point) => String(point.id) === pointId)

  useEffect(() => {
    const handleBeforeInstallPrompt = (event: Event) => {
      event.preventDefault()
      setInstallPrompt(event as InstallPromptEvent)
    }
    const handleAppInstalled = () => setInstallPrompt(null)

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt)
    window.addEventListener('appinstalled', handleAppInstalled)
    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt)
      window.removeEventListener('appinstalled', handleAppInstalled)
    }
  }, [])

  const installApp = async () => {
    if (!installPrompt) return
    await installPrompt.prompt()
    await installPrompt.userChoice
    setInstallPrompt(null)
  }

  const openOrder = () => {
    setOrderStep(1)
    setLocality('')
    setPointId('')
    setOrderProducts([{ link: '', price: '', quantity: '1', details: '', detailsOpen: false }])
    setPaymentSettings(null)
    setPaymentSettingsLoading(false)
    setReceiptFile(null)
    setLinkError('')
    setOrderOpen(true)
  }

  const requestOrder = () => {
    if (!customer) {
      setPendingOrder(true)
      setCustomerAuthMode('register')
      setCustomerAuthOpen(true)
      return
    }
    openOrder()
  }

  const customerAuthenticated = (nextCustomer: Customer) => {
    onCustomerAuthenticated(nextCustomer)
    setCustomerAuthOpen(false)
    if (pendingOrder) {
      setPendingOrder(false)
      openOrder()
    }
  }

  const continueOrder = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!locality || !activePoints.some((point) => String(point.id) === pointId)) return
    setOrderStep(2)
    setLinkError('')
  }

  const validateOrderLinks = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setLinkError('')

    const cleanedProducts = orderProducts.map((product) => ({
      ...product,
      link: keepSheinUrl(product.link),
    }))
    if (cleanedProducts.some((product, index) => product.link !== orderProducts[index].link)) {
      setOrderProducts(cleanedProducts)
    }

    if (cleanedProducts.some((product) => !product.link.trim())) {
      setLinkError('Completa cada enlace o elimina los campos vacíos.')
      return
    }

    if (cleanedProducts.some((product) => !product.price.trim()
      || !Number.isFinite(Number(product.price))
      || Number(product.price) <= 0)) {
      setLinkError('Indica el precio mostrado en Shein para cada producto.')
      return
    }

    if (cleanedProducts.some((product) => !product.quantity.trim()
      || !Number.isInteger(Number(product.quantity))
      || Number(product.quantity) <= 0
      || Number(product.quantity) > 2147483647)) {
      setLinkError('Indica una cantidad entera entre 1 y 2 147 483 647 para cada producto.')
      return
    }

    const invalidLink = cleanedProducts.find(({ link }) => {
      try {
        const url = new URL(link.trim())
        const host = url.hostname.toLowerCase()
        return !['http:', 'https:'].includes(url.protocol)
          || !(host === 'shein.com' || host.endsWith('.shein.com'))
      } catch {
        return true
      }
    })

    if (invalidLink) {
      setLinkError('Usa enlaces válidos de Shein (shein.com).')
      return
    }

    setOrderProducts(cleanedProducts)
    setPaymentSettingsLoading(true)
    try {
      const { data, error } = await supabase.rpc('get_customer_payment_settings')
      if (error) throw error
      if (!Array.isArray(data) || data.length === 0) {
        setLinkError('La administración todavía no ha configurado los datos de transferencia.')
        return
      }
      setPaymentSettings(mapPaymentSettings(data[0]))
      setReceiptFile(null)
      setOrderStep(3)
    } catch (cause: unknown) {
      setLinkError(getCustomerOrderError(cause) || 'No se pudieron cargar los datos de transferencia.')
    } finally {
      setPaymentSettingsLoading(false)
    }
  }

  const finishOrder = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!customer || !locality || !pointId) {
      setLinkError('Inicia sesión y selecciona un punto de recogida.')
      return
    }
    if (!receiptFile) {
      setLinkError('Adjunta la captura de la transferencia para continuar.')
      return
    }
    setLinkError('')
    setSavingOrder(true)
    try {
      const selectedPoint = activePoints.find((point) => String(point.id) === pointId)
      if (!selectedPoint || !selectedPoint.localities.includes(locality)) {
        setLinkError('Selecciona un punto de recogida habilitado para esta localidad.')
        return
      }

      const orderId = crypto.randomUUID()
      const tracking = `CU-${crypto.randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase()}`
      const storagePath = await uploadTransferImage(customer.id, orderId, receiptFile)
      const { error } = await supabase.rpc('customer_create_order_with_transfer', {
        p_order_id: orderId,
        p_tracking: tracking,
        p_links: orderProducts.map((product) => keepSheinUrl(product.link)),
        p_prices: orderProducts.map((product) => Number(product.price)),
        p_quantities: orderProducts.map((product) => Number(product.quantity)),
        p_product_details: orderProducts.map((product) => product.details.trim()),
        p_locality: locality,
        p_pickup_point: selectedPoint.address,
        p_storage_path: storagePath,
      })
      if (error) throw error
      setOrderOpen(false)
      onOrderCreated()
    } catch (cause: unknown) {
      setLinkError(getCustomerOrderError(cause) || 'No se pudo guardar el pedido en Supabase.')
    } finally {
      setSavingOrder(false)
    }
  }

  const basePriceCents = orderProducts.map((product) => Math.round(Number(product.price) * Number(product.quantity) * 100))
  const transferCents = basePriceCents.map((cents) => Math.round(cents * (paymentSettings?.exchangeRate ?? 0)))
  const totalTransferCents = transferCents.reduce((total, cents) => total + cents, 0)

  return (
    <div className="home-page">
      <header className="site-header">
        <a className="site-brand" href="#inicio" aria-label="FashionShop, inicio">
          <span className="site-brand-mark"><Package size={20} /></span>
          <span>FashionShop</span>
        </a>
        <button className="mobile-menu" aria-label="Abrir menú" onClick={() => setMenuOpen((open) => !open)}><Menu size={21} /></button>
        <nav className={menuOpen ? 'site-nav open' : 'site-nav'}>
          <a href="#como-funciona" onClick={() => setMenuOpen(false)}>Cómo funciona</a>
          <a href="#cobertura" onClick={() => setMenuOpen(false)}>Cobertura</a>
          {customer
            ? <button className="nav-order" onClick={() => { setMenuOpen(false); onOpenProfile() }}>Mi perfil</button>
            : <button className="nav-order" onClick={() => { setMenuOpen(false); setCustomerAuthMode('register'); setCustomerAuthOpen(true) }}>Crear cuenta</button>}
          {!customer && <button className="admin-entry" onClick={() => { setMenuOpen(false); setCustomerAuthMode('login'); setCustomerAuthOpen(true) }}>Iniciar sesión</button>}
          {installPrompt && <button className="install-app-button" onClick={installApp}>Instalar app</button>}
        </nav>
      </header>

      <main>
        <section className="home-hero" id="inicio">
          <div className="hero-copy">
            <span className="hero-kicker"><span /> RECOGIDA LOCAL EN JESUS MENENDEZ</span>
            <h1>Tus compras,<br />más cerca de <em>casa.</em></h1>
            <p>Recibe tus paquetes en los puntos de recogida disponibles para Chaparra, Puerto Padre, Delicia y Lora. Sin entregas a domicilio.</p>
            <div className="hero-actions">
              <button className="hero-primary" onClick={requestOrder}>Iniciar un pedido <ArrowRight size={17} /></button>
              <a className="hero-secondary" href="#como-funciona">Conoce cómo funciona <ArrowDown size={16} /></a>
            </div>
            <div className="hero-locations"><MapPin size={16} /><span>Chaparra</span><i /><span>Puerto Padre</span><i /><span>Delicia</span><i /><span>Lora</span></div>
          </div>
          <div className="hero-art" aria-label="Ilustración de paquete listo para recoger">
            <div className="art-orbit orbit-one" />
            <div className="art-orbit orbit-two" />
            <div className="art-sun" />
            <div className="art-ground" />
            <div className="art-pin pin-left"><MapPin size={20} /></div>
            <div className="art-pin pin-right"><MapPin size={20} /></div>
            <div className="art-path"><span /><span /><span /></div>
            <div className="art-package"><div className="package-flap" /><Package size={60} strokeWidth={1.1} /><span>FashionShop</span></div>
            <div className="art-card"><span className="art-check"><Check size={14} /></span><span><strong>Recogida disponible</strong><small>En tu punto autorizado</small></span></div>
            <div className="art-caption"><Compass size={14} /> LAS TUNAS, CUBA</div>
          </div>
        </section>

        <section className="trust-strip" aria-label="Características del servicio">
          <div><span className="trust-icon"><MapPin size={18} /></span><span><strong>Recogida presencial</strong><small>En punto autorizado</small></span></div>
          <div><span className="trust-icon"><ShieldCheck size={18} /></span><span><strong>Código privado</strong><small>Para confirmar tu entrega</small></span></div>
          <div><span className="trust-icon"><Clock3 size={18} /></span><span><strong>Seguimiento</strong><small>Conoce el estado del paquete</small></span></div>
        </section>

        <section className="how-section" id="como-funciona">
          <div className="section-heading">
            <span className="section-kicker">CÓMO FUNCIONA</span>
            <h2>Comprar en SHEIN nunca fue tan fácil</h2>
            <p>Sigue estos 5 pasos y nosotros nos encargamos del resto.</p>
          </div>
          <div className="steps-grid">
            <article className="step-card">
              <span className="step-number">01</span>
              <span className="step-illustration" aria-hidden="true"><Users size={48} strokeWidth={1.6} /></span>
              <h3>Crea tu cuenta e inicia sesión</h3>
              <p>Regístrate con tu número de teléfono y una contraseña. Después, inicia sesión para acceder a tu cuenta.</p>
            </article>
            <article className="step-card">
              <span className="step-number">02</span>
              <span className="step-illustration" aria-hidden="true"><Search size={48} strokeWidth={1.6} /></span>
              <h3>Elige lo que quieres comprar</h3>
              <p>Entra en SHEIN, busca los productos que te interesan y copia el enlace de cada artículo.</p>
            </article>
            <article className="step-card">
              <span className="step-number">03</span>
              <span className="step-illustration" aria-hidden="true"><ClipboardCheck size={48} strokeWidth={1.6} /></span>
              <h3>Realiza tu pedido</h3>
              <p>Indica los productos y transfiere su valor. Adjunta la captura de la transferencia; el pedido quedará pendiente hasta que un administrador la apruebe.</p>
            </article>
            <article className="step-card">
              <span className="step-number">04</span>
              <span className="step-illustration" aria-hidden="true"><Truck size={48} strokeWidth={1.6} /></span>
              <h3>Espera la llegada de tu pedido</h3>
              <p>Una vez aprobado el comprobante, gestionamos tu compra. Consulta desde tu cuenta el estado del pedido hasta su llegada.</p>
            </article>
            <article className="step-card">
              <span className="step-number">05</span>
              <span className="step-illustration" aria-hidden="true"><MapPin size={48} strokeWidth={1.6} /></span>
              <h3>Recoge tu pedido</h3>
              <p>Cuando esté disponible, consulta el estado y tu código privado en tu cuenta. Luego, acude al punto de recogida que seleccionaste para tu localidad.</p>
            </article>
          </div>
        </section>

        <section className="coverage-section" id="cobertura">
          <div className="coverage-copy">
            <span className="section-kicker">NUESTRA COBERTURA</span>
            <h2>Local, sencillo,<br />hecho para ti.</h2>
            <p>Por ahora, atendemos únicamente estas localidades. En el pedido podrás elegir un punto de recogida que esté activo.</p>
            <div className="coverage-note"><MapPin size={17} /><span><strong>No ofrecemos entrega a domicilio.</strong><br />Todos los paquetes se recogen presencialmente.</span></div>
          </div>
          <div className="coverage-list">
            <article><span className="coverage-number">01</span><div><h3>Chaparra</h3><p>Jesús Menéndez, Las Tunas, Cuba</p></div><MapPin size={20} /></article>
            <article><span className="coverage-number">02</span><div><h3>Puerto Padre</h3><p>Las Tunas, Cuba</p></div><MapPin size={20} /></article>
            <article><span className="coverage-number">03</span><div><h3>Delicia</h3><p>Jesús Menéndez, Las Tunas, Cuba</p></div><MapPin size={20} /></article>
            <article><span className="coverage-number">04</span><div><h3>Lora</h3><p>Jesús Menéndez, Las Tunas, Cuba</p></div><MapPin size={20} /></article>
            <div className="points-status">
              <span className={activePoints.length ? 'availability-dot on' : 'availability-dot'} />
              {activePoints.length
                ?                 <span><strong>{activePoints[0].name}:</strong> {activePoints[0].address}. {activePoints[0].hours} Localidades atendidas: {activePoints[0].localities.join(', ')}.</span>
                : 'Los puntos se habilitarán cuando sean registrados por administración.'}
            </div>
          </div>
        </section>

        <section className="home-cta">
          <div><span className="section-kicker">¿LISTO PARA EMPEZAR?</span><h2>Tu próximo paquete,<br />más cerca.</h2></div>
          <button className="hero-primary" onClick={requestOrder}>Seleccionar punto de recogida <ArrowRight size={17} /></button>
        </section>
      </main>

      <footer className="site-footer">
        <a className="site-brand footer-brand" href="#inicio"><span className="site-brand-mark"><Package size={18} /></span><span>FashionShop</span></a>
        <span>Recogida autorizada en Jesus Menendez</span>
        {customer
          ? <button onClick={onOpenProfile}>Mi perfil</button>
          : <button onClick={() => { setCustomerAuthMode('login'); setCustomerAuthOpen(true) }}>Iniciar sesión</button>}
      </footer>

      {customerAuthOpen && <CustomerAuthModal
        mode={customerAuthMode}
        onModeChange={setCustomerAuthMode}
        onClose={() => { setCustomerAuthOpen(false); setPendingOrder(false) }}
        onSuccess={customerAuthenticated}
      />}

      {orderOpen && (
        <div className="modal-backdrop" onMouseDown={() => setOrderOpen(false)}>
          <div className="modal order-modal" onMouseDown={(event) => event.stopPropagation()}>
            <div className="modal-header"><div><span className="eyebrow">PEDIDO · PASO {orderStep} DE 4</span><h2>{orderStep === 1 ? 'Elige dónde recoger' : orderStep === 2 ? 'Añade tus enlaces de Shein' : orderStep === 3 ? 'Realiza la transferencia' : 'Confirma tu pedido'}</h2></div><button type="button" className="icon-button" aria-label="Cerrar" onClick={() => setOrderOpen(false)}><X size={19} /></button></div>
            {orderStep === 1 ? (
              <form onSubmit={continueOrder}>
                <p className="verify-copy">Selecciona la localidad y el punto de recogida para continuar con tu pedido.</p>
                <label>Localidad<select value={locality} onChange={(event) => { setLocality(event.target.value as Locality | ''); setPointId('') }} required><option value="" disabled>Selecciona una localidad</option><option value="Chaparra">Chaparra</option><option value="Puerto Padre">Puerto Padre</option><option value="Delicia">Delicia</option><option value="Lora">Lora</option></select></label>
                <label>Punto de recogida<select value={pointId} onChange={(event) => setPointId(event.target.value)} required disabled={!locality || !availablePoints.length}><option value="">{locality ? availablePoints.length ? 'Selecciona un punto' : 'No hay puntos activos en esta localidad' : 'Primero selecciona una localidad'}</option>{availablePoints.map((point) => <option value={point.id} key={point.id}>{point.name} · {point.address}</option>)}</select></label>
                {selectedPickupPoint && <div className="no-points-note">Horario para recoger: {selectedPickupPoint.hours}</div>}
                {!availablePoints.length && locality && <div className="no-points-note">Aún no hay puntos habilitados en {locality}. No se puede continuar sin un punto activo.</div>}
                <div className="modal-actions"><button type="button" className="secondary-button" onClick={() => setOrderOpen(false)}>Cancelar</button><button className="primary-button" type="submit" disabled={!locality || !pointId || !availablePoints.some((point) => String(point.id) === pointId)}>Continuar</button></div>
              </form>
            ) : orderStep === 2 ? (
              <form onSubmit={validateOrderLinks}>
                <div className="order-selection-summary">
                  <MapPin size={16} />
                  <span><strong>{locality} · {selectedPickupPoint?.name}</strong>{selectedPickupPoint?.address}<br />Horario: {selectedPickupPoint?.hours}</span>
                  <button type="button" onClick={() => setOrderStep(1)}>Editar</button>
                </div>
                <p className="verify-copy link-instructions">Pega el enlace de cada producto e indica su cantidad y precio unitario tal como aparece en SHEIN.</p>
                <div className="order-links-list">
                  {orderProducts.map((product, index) => (
                    <div className="order-product-entry" key={index}>
                      <div className="order-link-row">
                      <label htmlFor={`shein-link-${index}`}>Enlace {index + 1}<input id={`shein-link-${index}`} type="url" inputMode="url" value={product.link} onPaste={(event) => { event.preventDefault(); const cleaned = keepSheinUrl(event.clipboardData.getData('text')); setOrderProducts((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, link: cleaned } : item)); setLinkError('') }} onChange={(event) => { const cleaned = keepSheinUrl(event.target.value); setOrderProducts((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, link: cleaned } : item)); setLinkError('') }} placeholder="https://...shein.com/..." required /></label>
                      <label htmlFor={`shein-quantity-${index}`}>Cantidad<input id={`shein-quantity-${index}`} type="number" inputMode="numeric" min="1" max="2147483647" step="1" value={product.quantity} onChange={(event) => { setOrderProducts((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, quantity: event.target.value } : item)); setLinkError('') }} required /></label>
                      <label htmlFor={`shein-price-${index}`}>Precio unitario<input id={`shein-price-${index}`} type="number" inputMode="decimal" min="0.01" step="0.01" value={product.price} onChange={(event) => { setOrderProducts((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, price: event.target.value } : item)); setLinkError('') }} placeholder="0.00" required /></label>
                      {orderProducts.length > 1 && <button className="remove-link" type="button" aria-label={`Eliminar producto ${index + 1}`} onClick={() => { setOrderProducts((current) => current.filter((_, itemIndex) => itemIndex !== index)); setLinkError('') }}><X size={16} /></button>}
                      </div>
                      <button
                        className="product-details-toggle"
                        type="button"
                        aria-expanded={product.detailsOpen}
                        aria-controls={`shein-details-${index}`}
                        onClick={() => setOrderProducts((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, detailsOpen: !item.detailsOpen } : item))}
                      >
                        {product.detailsOpen ? 'Ocultar información' : product.details ? 'Editar información' : 'Añadir información del artículo'}
                      </button>
                      {product.detailsOpen && (
                        <label className="product-details-field" htmlFor={`shein-details-${index}`}>
                          Detalles del artículo (opcional)
                          <textarea
                            id={`shein-details-${index}`}
                            value={product.details}
                            maxLength={500}
                            rows={3}
                            onChange={(event) => setOrderProducts((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, details: event.target.value } : item))}
                            placeholder="Talla, color, modelo u otra indicación"
                          />
                        </label>
                      )}
                    </div>
                  ))}
                </div>
                <button className="add-link" type="button" disabled={orderProducts.length >= 8} onClick={() => { setOrderProducts((current) => [...current, { link: '', price: '', quantity: '1', details: '', detailsOpen: false }]); setLinkError('') }}><Plus size={16} /> Añadir otro enlace</button>
                {linkError && <div className="form-error">{linkError}</div>}
                <div className="modal-actions"><button type="button" className="secondary-button" onClick={() => { setOrderStep(1); setLinkError('') }}>Volver</button><button className="primary-button" type="submit" disabled={paymentSettingsLoading}>{paymentSettingsLoading ? 'Cargando pago…' : 'Continuar'}</button></div>
              </form>
            ) : null}
            {orderStep === 3 && paymentSettings && (
              <div>
                <div className="order-selection-summary">
                  <MapPin size={16} />
                  <span><strong>{locality} · {selectedPickupPoint?.name}</strong>{selectedPickupPoint?.address}<br />Horario: {selectedPickupPoint?.hours}</span>
                  <button type="button" onClick={() => { setOrderStep(1); setLinkError('') }}>Editar recogida</button>
                </div>
                <section className="order-price-summary" aria-label="Resumen de precios">
                  <div className="order-price-summary-heading">
                    <strong>Transferencia inicial</strong>
                    <span>Solo el precio de SHEIN, sin el 30%</span>
                  </div>
                  {orderProducts.map((_, index) => {
                    return (
                      <div className="order-price-row" key={`price-${index}`}>
                        <span>Producto {index + 1} × {orderProducts[index].quantity}</span>
                        <span>{formatPrice(basePriceCents[index])} USD</span>
                        <strong>{formatCupAmount(transferCents[index])}</strong>
                      </div>
                    )
                  })}
                  <div className="order-price-total">
                    <span>Total a transferir · {formatPrice(basePriceCents.reduce((total, cents) => total + cents, 0))} USD</span>
                    <strong>{formatCupAmount(totalTransferCents)}</strong>
                  </div>
                </section>
                <div className="payment-instructions">
                  <strong>Datos para transferir</strong>
                  <div><span>Tarjeta CUP</span><b>{paymentSettings.cardNumber.replace(/(\d{4})(?=\d)/g, '$1 ')}</b></div>
                  <div><span>Teléfono para confirmar</span><b>{paymentSettings.phoneNumber}</b></div>
                  <div><span>Tasa aplicada</span><b>1 USD = {formatCupAmount(Math.round(paymentSettings.exchangeRate * 100))}</b></div>
                  <p>Transfiere solo el valor de los productos. El 30% por el servicio se paga al recibirlos. Después adjunta la captura para que el administrador la revise.</p>
                </div>
                <label className="receipt-file-label" htmlFor="transfer-receipt">
                  Captura de la transferencia (JPG, PNG o WebP; máximo 10 MB)
                  <input
                    id="transfer-receipt"
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={(event) => {
                      const file = event.target.files?.[0]
                      if (!file) return
                      try {
                        validateTransferImage(file)
                        setReceiptFile(file)
                        setLinkError('')
                      } catch (cause: unknown) {
                        setReceiptFile(null)
                        setLinkError(getErrorMessage(cause) || 'La imagen no es válida.')
                        event.currentTarget.value = ''
                      }
                    }}
                  />
                </label>
                {receiptFile && <div className="receipt-file-name">{receiptFile.name} · {(receiptFile.size / (1024 * 1024)).toFixed(2)} MB</div>}
                {linkError && <div className="form-error" role="alert">{linkError}</div>}
                <div className="modal-actions">
                  <button type="button" className="secondary-button" onClick={() => { setOrderStep(2); setLinkError('') }}>Volver</button>
                  <button type="button" className="primary-button" onClick={() => { setLinkError(''); setOrderStep(4) }} disabled={!receiptFile}>Continuar</button>
                </div>
              </div>
            )}
            {orderStep === 4 && paymentSettings && (
              <form onSubmit={finishOrder}>
                <p className="verify-copy">Confirma los datos y envía el comprobante. El pedido aparecerá en tu perfil como pendiente hasta que un administrador revise la captura.</p>
                <div className="order-price-total confirmation-total">
                  <span>Transferencia inicial</span>
                  <strong>{formatCupAmount(totalTransferCents)}</strong>
                </div>
                <div className="receipt-file-name">Captura seleccionada: {receiptFile?.name || 'No seleccionada'}</div>
                <div className="customer-contact-summary">
                  <div><span>Nombre completo</span><strong>{customer?.fullName}</strong></div>
                  <div><span>Teléfono de contacto</span><strong>{customer?.phone}</strong></div>
                  <div><span>Recogida</span><strong>{locality} · {selectedPickupPoint?.name}</strong></div>
                </div>
                {linkError && <div className="form-error" role="alert">{linkError}</div>}
                <div className="modal-actions"><button type="button" className="secondary-button" onClick={() => { setOrderStep(3); setLinkError('') }}>Volver</button><button className="primary-button" type="submit" disabled={savingOrder || !receiptFile}>{savingOrder ? 'Enviando…' : 'Enviar captura y pedido'}</button></div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function StatusBadge({ status }: { status: PackageStatus }) {
  const type = status === 'Pendiente de aprobación' ? 'pending-approval' : status === 'Devuelto' ? 'refunded' : status === 'Entregado' ? 'delivered' : status === 'Disponible para recoger' ? 'available' : status === 'En tránsito' || status === 'En traslado' ? 'transit' : 'pending'
  return <span className={`status-badge ${type}`}><i />{status}</span>
}

export default App
