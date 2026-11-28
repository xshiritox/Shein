import { createClient } from '@supabase/supabase-js'

const supabaseUrl = 'https://oweyuzmglsweljncwgjx.supabase.co'
const supabasePublishableKey = 'sb_publishable_M-ukwqYOZvV6m2S8ItbyvA_EvunECe6'

export const supabase = createClient(supabaseUrl, supabasePublishableKey)

export function phoneToAuthEmail(phone: string) {
  const digits = phone.replace(/\D/g, '')
  return `phone-${digits}@accounts.cupack.invalid`
}
