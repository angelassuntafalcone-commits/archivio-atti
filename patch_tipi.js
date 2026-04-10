require('dotenv').config({ path: './.env.local' });
const { createClient } = require('@supabase/supabase-js');
const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function patch() {
  console.log('Correzione tipo_atto_id da 1 a 3...');
  // Determina = 3, Delibera = 1. Aggiorna tutto ciò che ha id 1 a 3!
  const { data, error } = await supabase.from('atti').update({ tipo_atto_id: 3 }).eq('tipo_atto_id', 1);
  console.log('Fatto', error || 'Nessun errore');
}

patch();
