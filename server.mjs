import { createHash, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const scrypt = promisify(scryptCallback)
const sessionLifetimeMs = 12 * 60 * 60 * 1000
const failedAttemptWindowMs = 15 * 60 * 1000
const maxFailedAttempts = 5
const maxRequestBytes = 16384
const sessions = new Map()
const failedAttempts = new Map()
const scryptOptions = { N: 32768, r: 8, p: 1, maxmem: 128 * 1024 * 1024 }
const dataDirectory = fileURLToPath(new URL('./.data/', import.meta.url))
const dataFile = fileURLToPath(new URL('./.data/cupack.json', import.meta.url))

try {
  const contents = readFileSync(new URL('./.env.local', import.meta.url), 'utf8')
  for (const line of contents.split(/\r?\n/)) {
    const separator = line.indexOf('=')
    if (separator <= 0 || line.trimStart().startsWith('#')) continue
    const key = line.slice(0, separator).trim()
    const value = line.slice(separator + 1).trim()
    if (process.env[key] === undefined) process.env[key] = value
  }
} catch (error) {
  if (error.code !== 'ENOENT') throw error
}

const adminUsername = process.env.ADMIN_USERNAME
const passwordSaltHex = process.env.ADMIN_PASSWORD_SALT
const passwordHashHex = process.env.ADMIN_PASSWORD_HASH
const adminAuthConfigured = Boolean(
  adminUsername
  && passwordSaltHex
  && passwordHashHex
  && /^[0-9a-f]{32}$/i.test(passwordSaltHex)
  && /^[0-9a-f]{128}$/i.test(passwordHashHex),
)
if (!adminAuthConfigured) {
  console.error('Admin authentication is disabled. Configure ADMIN_USERNAME, ADMIN_PASSWORD_SALT, and ADMIN_PASSWORD_HASH to enable it.')
}

const passwordSalt = adminAuthConfigured ? Buffer.from(passwordSaltHex, 'hex') : null
const expectedPasswordHash = adminAuthConfigured ? Buffer.from(passwordHashHex, 'hex') : null
mkdirSync(dataDirectory, { recursive: true })

let store = { users: [], orders: [] }
if (existsSync(dataFile)) {
  const savedData = JSON.parse(readFileSync(dataFile, 'utf8'))
  if (!Array.isArray(savedData.orders)) {
    throw new Error('The local customer data file has an invalid format.')
  }
  const savedUsers = Array.isArray(savedData.users) ? savedData.users : []
  store = {
    users: savedUsers
      .filter((user) => typeof user.id === 'string' && typeof user.phone === 'string')
      .map((user) => ({
        id: user.id,
        fullName: typeof user.fullName === 'string' ? user.fullName : '',
        phone: user.phone,
        createdAt: typeof user.createdAt === 'string' ? user.createdAt : '',
      })),
    orders: savedData.orders,
  }
  if (savedUsers.length > 0) saveStore()
}

function saveStore() {
  const temporaryFile = `${dataFile}.${randomBytes(8).toString('hex')}.tmp`
  writeFileSync(temporaryFile, JSON.stringify(store), { mode: 0o600 })
  renameSync(temporaryFile, dataFile)
}

function sendJson(response, status, data, headers = {}) {
  response.writeHead(status, {
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  })
  response.end(JSON.stringify(data))
}

async function readJson(request) {
  const chunks = []
  let bytes = 0
  for await (const chunk of request) {
    bytes += chunk.length
    if (bytes > maxRequestBytes) {
      const error = new Error('Request body is too large.')
      error.status = 413
      throw error
    }
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    const error = new Error('Invalid JSON request.')
    error.status = 400
    throw error
  }
}

function safeTextEqual(left, right) {
  const leftHash = createHash('sha256').update(left).digest()
  const rightHash = createHash('sha256').update(right).digest()
  return timingSafeEqual(leftHash, rightHash)
}

function getSessionToken(request) {
  const cookie = request.headers.cookie?.split(';').map((part) => part.trim())
    .find((part) => part.startsWith('cupack_admin='))
  return cookie?.slice('cupack_admin='.length)
}

function getValidSession(request) {
  const token = getSessionToken(request)
  if (!token) return null
  const expiry = sessions.get(token)
  if (!expiry) return null
  if (expiry <= Date.now()) {
    sessions.delete(token)
    return null
  }
  return token
}

function sessionCookie(token, maxAge) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : ''
  return `cupack_admin=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure}`
}

async function getCustomer(request, response) {
  const accessToken = /^Bearer ([^\s]+)$/.exec(request.headers.authorization || '')?.[1]
  if (!accessToken) {
    sendJson(response, 401, { error: 'Inicia sesión para continuar.' })
    return null
  }

  const supabaseUrl = process.env.VITE_SUPABASE_URL
  const supabaseAnonKey = process.env.VITE_SUPABASE_ANON_KEY
  if (!supabaseUrl || !supabaseAnonKey) {
    sendJson(response, 503, { error: 'El servicio de cuentas no está configurado.' })
    return null
  }

  try {
    const authResponse = await fetch(`${supabaseUrl.replace(/\/+$/, '')}/auth/v1/user`, {
      headers: {
        apikey: supabaseAnonKey,
        Authorization: `Bearer ${accessToken}`,
      },
      signal: AbortSignal.timeout(10000),
    })
    if (authResponse.status === 401 || authResponse.status === 403) {
      sendJson(response, 401, { error: 'Tu sesión ha caducado. Inicia sesión de nuevo.' })
      return null
    }
    if (!authResponse.ok) {
      throw new Error(`Supabase Auth returned ${authResponse.status}.`)
    }

    const user = await authResponse.json()
    const fullName = user.user_metadata?.full_name
    const phone = user.user_metadata?.contact_phone || user.phone || user.user_metadata?.phone
    if (typeof user.id !== 'string' || typeof phone !== 'string' || typeof fullName !== 'string') {
      sendJson(response, 403, { error: 'La cuenta no tiene un perfil de cliente válido.' })
      return null
    }
    const customer = {
      id: user.id,
      fullName,
      phone,
      createdAt: user.created_at,
    }
    const phoneDigits = customer.phone.replace(/\D/g, '')
    const phoneKey = phoneDigits.length === 11 && phoneDigits.startsWith('53')
      ? phoneDigits.slice(2)
      : phoneDigits
    const legacyUser = store.users.find((savedUser) => {
      if (savedUser.id === customer.id) return false
      const savedDigits = savedUser.phone.replace(/\D/g, '')
      const savedPhoneKey = savedDigits.length === 11 && savedDigits.startsWith('53')
        ? savedDigits.slice(2)
        : savedDigits
      return savedPhoneKey === phoneKey
    })
    if (legacyUser) {
      for (const order of store.orders) {
        if (order.userId === legacyUser.id) order.userId = customer.id
      }
      store.users = store.users.filter((savedUser) => savedUser.id !== legacyUser.id)
      saveStore()
    }
    return customer
  } catch (error) {
    console.error('Could not validate the Supabase customer session:', error)
    sendJson(response, 503, { error: 'No se pudo validar la sesión. Inténtalo de nuevo.' })
    return null
  }
}

function safeOrder(order) {
  const { privatePickupCode, ...customerOrder } = order
  delete customerOrder.userId
  return {
    ...customerOrder,
    ...(order.status === 'Disponible para recoger' ? { pickupCode: privatePickupCode } : {}),
  }
}

function isSheinLink(value) {
  try {
    const url = new URL(value)
    const host = url.hostname.toLowerCase()
    return ['http:', 'https:'].includes(url.protocol)
      && (host === 'shein.com' || host.endsWith('.shein.com'))
  } catch {
    return false
  }
}

const server = createServer(async (request, response) => {
  if (request.url === '/api/auth/session' && request.method === 'GET') {
    if (!getValidSession(request)) {
      sendJson(response, 401, { authenticated: false })
      return
    }
    sendJson(response, 200, { authenticated: true })
    return
  }

  if (request.url === '/api/auth/logout' && request.method === 'POST') {
    const token = getSessionToken(request)
    if (token) sessions.delete(token)
    sendJson(response, 200, { authenticated: false }, {
      'Set-Cookie': sessionCookie('', 0),
    })
    return
  }

  if (request.url === '/api/customer/session' && request.method === 'GET') {
    const user = await getCustomer(request, response)
    if (!user) return
    sendJson(response, 200, { authenticated: true, customer: user })
    return
  }

  if (request.url === '/api/customer/me' && request.method === 'GET') {
    const user = await getCustomer(request, response)
    if (!user) return
    const orders = store.orders
      .filter((order) => order.userId === user.id)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .map(safeOrder)
    sendJson(response, 200, { customer: publicCustomer(user), orders })
    return
  }

  if (request.url === '/api/customer/orders' && request.method === 'POST') {
    const user = await getCustomer(request, response)
    if (!user) return
    try {
      const body = await readJson(request)
      const localities = ['Chaparra', 'Puerto Padre']
      const links = body.links
      if (!localities.includes(body.locality) || String(body.pickupPointId) !== '1') {
        sendJson(response, 400, { error: 'Selecciona una localidad y un punto de recogida habilitado.' })
        return
      }
      if (!Array.isArray(links) || links.length < 1 || links.length > 8
        || links.some((link) => typeof link !== 'string' || link.length > 2048 || !isSheinLink(link))) {
        sendJson(response, 400, { error: 'Añade entre 1 y 8 enlaces válidos de Shein.' })
        return
      }

      let tracking
      do {
        tracking = `CU-${randomBytes(5).toString('hex').toUpperCase()}`
      } while (store.orders.some((order) => order.tracking === tracking))
      const order = {
        id: randomUUID(),
        userId: user.id,
        tracking,
        links: links.map((link) => link.trim()),
        locality: body.locality,
        pickupPoint: 'Jesús Menéndez, El Batey, calle 13 #2 entre 2 y 4',
        status: 'Pendiente de compra',
        privatePickupCode: randomBytes(16).toString('base64url').toUpperCase(),
        createdAt: new Date().toISOString(),
        deliveryDate: null,
      }
      store.orders.push(order)
      saveStore()
      sendJson(response, 201, { order: safeOrder(order) })
    } catch (error) {
      sendJson(response, error.status || 500, {
        error: error.status ? error.message : 'No se pudo guardar el pedido.',
      })
    }
    return
  }

  if (request.url !== '/api/auth/login' || request.method !== 'POST') {
    sendJson(response, 404, { error: 'Not found.' })
    return
  }

  if (!adminAuthConfigured) {
    sendJson(response, 503, { error: 'El acceso de administrador no está configurado.' })
    return
  }

  const clientAddress = request.socket.remoteAddress || 'unknown'
  const now = Date.now()
  let attempt = failedAttempts.get(clientAddress)
  if (!attempt || attempt.resetAt <= now) {
    attempt = { count: 0, resetAt: now + failedAttemptWindowMs }
    failedAttempts.set(clientAddress, attempt)
  }
  if (attempt.count >= maxFailedAttempts) {
    sendJson(response, 429, { error: 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.' })
    return
  }

  try {
    const body = await readJson(request)
    const username = typeof body.username === 'string' ? body.username.slice(0, 128) : ''
    const password = typeof body.password === 'string' ? body.password.slice(0, 1024) : ''
    const submittedHash = await scrypt(password, passwordSalt, 64, scryptOptions)
    const usernameMatches = safeTextEqual(username, adminUsername)
    const passwordMatches = timingSafeEqual(submittedHash, expectedPasswordHash)

    if (!usernameMatches || !passwordMatches) {
      attempt.count += 1
      sendJson(response, 401, { error: 'Usuario o contraseña incorrectos.' })
      return
    }

    failedAttempts.delete(clientAddress)
    const token = randomBytes(32).toString('base64url')
    sessions.set(token, Date.now() + sessionLifetimeMs)
    sendJson(response, 200, { authenticated: true }, {
      'Set-Cookie': sessionCookie(token, Math.floor(sessionLifetimeMs / 1000)),
    })
  } catch (error) {
    sendJson(response, error.status || 400, { error: error.status ? error.message : 'No se pudo procesar el inicio de sesión.' })
  }
})

const port = Number(process.env.AUTH_PORT || 3001)
const host = process.env.AUTH_HOST || '127.0.0.1'

server.listen(port, host, () => {
  console.log(`Admin authentication API listening on http://${host}:${port}`)
})
