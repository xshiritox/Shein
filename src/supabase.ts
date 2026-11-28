import { createClient } from '@supabase/supabase-js'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

export const supabase = supabaseUrl && supabaseAnonKey
  ? createClient(supabaseUrl, supabaseAnonKey)
  : null

export function phoneToAuthEmail(phone: string) {
  const digits = phone.replace(/\D/g, '')
  return `phone-${digits}@accounts.cupack.invalid`
}

export async function customerRequest(path: string, init: RequestInit = {}) {
  if (!supabase) {
    throw new Error('Configura VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY para habilitar las cuentas.')
  }

  const { data, error } = await supabase.auth.getSession()
  if (error) throw error
  if (!data.session) throw new Error('Inicia sesión para continuar.')

  const headers = new Headers(init.headers)
  headers.set('Authorization', `Bearer ${data.session.access_token}`)
  return fetch(path, { ...init, headers })
}
