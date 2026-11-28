import { createClient } from '@supabase/supabase-js'

const supabaseUrl = 'https://oweyuzmglsweljncwgjx.supabase.co'
const supabasePublishableKey = 'sb_publishable_M-ukwqYOZvV6m2S8ItbyvA_EvunECe6'

export const supabase = createClient(supabaseUrl, supabasePublishableKey)

export function phoneToAuthEmail(phone: string) {
  const digits = phone.replace(/\D/g, '')
  return `phone-${digits}@accounts.cupack.invalid`
}

export async function customerRequest(path: string, init: RequestInit = {}) {
  const { data, error } = await supabase.auth.getSession()
  if (error) throw error
  if (!data.session) throw new Error('Inicia sesión para continuar.')

  const headers = new Headers(init.headers)
  headers.set('Authorization', `Bearer ${data.session.access_token}`)
  return fetch(path, { ...init, headers })
}
