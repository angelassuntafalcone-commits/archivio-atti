require('dotenv').config({ path: './.env.local' });
const fs = require('fs');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');
const pdfParse = require('pdf-parse');

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

// Mappe di classificazione (copia logica da classificazione.ts per semplicità CLI)
const SETTORE_KEYWORDS = {
  1: ['affari generali', 'personale', 'organizzazione', 'legale', 'contratti', 'gare', 'appalti', 'risorse umane'],
  2: ['servizi al cittadino', 'anagrafe', 'stato civile', 'elettorale', 'istruzione', 'cultura', 'sociale', 'sport'],
  3: ['programmazione', 'territorio', 'urbanistica', 'edilizia privata', 'sue', 'prg', 'catasto', 'espropri'],
  4: ['affari finanziari', 'bilancio', 'tributi', 'ragioneria', 'economato', 'patrimonio', 'partecipate', 'imu', 'tari'],
  5: ['lavori pubblici', 'strade', 'infrastrutture', 'manutenzione', 'viabilità', 'cimitero', 'verde pubblico', 'illuminazione'],
  6: ['innovazione', 'smart city', 'digitale', 'informatico', 'ambiente', 'sanità', 'ecologia', 'rifiuti', 'energia']
};

const MATERIA_KEYWORDS = {
  1: ['atto di indirizzo', 'direttive'],
  2: ['regolamento', 'statuto'],
  3: ['programmazione', 'bilancio', 'rendiconto'],
  4: ['personale', 'concorsi', 'assunzioni'],
  5: ['politiche sociali', 'welfare', 'assistenza'],
  6: ['pubblica istruzione', 'scuola', 'mensa'],
  7: ['servizi demografici', 'anagrafe'],
  8: ['pnrr'],
  9: ['cultura', 'eventi', 'musei'],
  10: ['urbanistica', 'prg'],
  11: ['commercio', 'suap'],
  12: ['edilizia', 'sue', 'permesso di costruire'],
  13: ['manutenzioni immobili'],
  14: ['patrimonio', 'locazione'],
  15: ['lavori pubblici', 'appalto'],
  16: ['energia', 'illuminazione'],
  17: ['ambiente', 'rifiuti'],
  18: ['sanità', 'salute'],
  19: ['innovazione', 'ict', 'digitale'],
  20: ['polizia municipale', 'vigili urbani', 'sanzioni', 'multe'],
  21: ['affari legali', 'contenzioso'],
  22: ['staff sindaco', 'gabinetto']
};

function classifyText(text) {
  text = text.toLowerCase();
  const countMatches = (keywords) => keywords.filter(k => text.includes(k)).length;
  
  let bestSettore = null; let maxSM = 0;
  for (const [id, keys] of Object.entries(SETTORE_KEYWORDS)) {
    const matches = countMatches(keys);
    if (matches > maxSM) { maxSM = matches; bestSettore = parseInt(id); }
  }
  
  let bestMateria = null; let maxMM = 0;
  for (const [id, keys] of Object.entries(MATERIA_KEYWORDS)) {
    const matches = countMatches(keys);
    if (matches > maxMM) { maxMM = matches; bestMateria = parseInt(id); }
  }
  
  return {
    settore_id: bestSettore,
    materia_id: bestMateria,
    confidence_score: (maxSM + maxMM) / 10
  };
}

// Configurazione percorso cartella "Atti_Drive"
const DRIVE_BASE_PATH = '/Users/gianniscolavino/Desktop/Atti_Drive/delibere di giunta';

async function uploadFile(year, file, filePath) {
  console.log(`\n📄 [${year}] Analisi di ${file}...`);
  
  // 1. Regex per capire numero e anno, supporta DOC23_00540.pdf O 23_00540.pdf
  const match = file.match(/(?:DOC)?(\d{2})_(\d+)\.pdf/i);
  let numeroStr = match ? match[2] : null;
  const numero = numeroStr ? parseInt(numeroStr, 10).toString() : null; // toglie zeri iniziali
  
  // Se la cartella non è un numero (es "Delibere di GIUNTA COMUNALE"), deduciamo l'anno dal nome file.
  let anno = parseInt(year);
  if (isNaN(anno) && match) {
    anno = 2000 + parseInt(match[1], 10);
  }
  
  let dataAtto = isNaN(anno) ? '2000-01-01' : `${anno}-01-01`;

  // Controlla se è già nel DB per non duplicarlo
  if (numero && !isNaN(anno)) {
    const { data: exist } = await supabase.from('atti').select('id').eq('numero', numero).eq('anno', anno).eq('tipo_atto_id', 1).single();
    if (exist) {
      console.log(`⏩ L'atto ${file} (N° ${numero}/${anno}) esiste già. Salto.`);
      return true;
    }
  }

  try {
    // 2. Lettura File
    const buffer = fs.readFileSync(filePath);
    
    // 3. Upload Storage
    const storagePath = `storici/${year}/${file}`;
    const { data: sto, error: stoErr } = await supabase.storage.from('atti-pdf').upload(storagePath, buffer, { contentType: 'application/pdf', upsert: true });
    
    if (stoErr) {
      console.error(`❌ Errore storage per ${file}: ${stoErr.message}`);
      return false;
    }

    // 4. Estrazione OCR
    let testo_ocr = '';
    try {
      const pdfData = await pdfParse(buffer);
      testo_ocr = pdfData.text?.trim() ?? '';
    } catch (e) {
      console.warn(`⚠️  OCR Fallito per ${file}`);
    }

    // 5. Classificazione
    const classificazione = classifyText(`Delibera di Giunta n. ${numero ?? ''} ${testo_ocr}`);

    // 6. Signed URL (può durare 10 anni)
    const { data: urlData } = await supabase.storage.from('atti-pdf').createSignedUrl(storagePath, 60 * 60 * 24 * 3650);

    // 7. Salva a DB
    const { error: dbErr } = await supabase.from('atti').insert({
      numero: numero,
      anno: anno,
      tipo_atto_id: 1, // 1 = Delibera di Giunta
      oggetto: testo_ocr.substring(0, 150).replace(/\s+/g, ' ') + '...', // Oggetto placeholder
      testo_ocr: testo_ocr,
      pdf_url: urlData?.signedUrl,
      pdf_path: storagePath,
      data_atto: dataAtto, // Data sicura anche in caso di NaN
      settore_id: classificazione.settore_id,
      materia_id: classificazione.materia_id,
      classificato_automaticamente: true,
      confidence_score: Math.min(classificazione.confidence_score, 1)
    });

    if (dbErr) {
      console.error(`❌ Errore DB per ${file}: ${dbErr.message}`);
      return false;
    }
    
    console.log(`✅ [OK] ${file} caricato e indicizzato!`);
    return true;

  } catch (err) {
    console.error(`❌ Errore critico per ${file}:`, err.message);
    return false;
  }
}

function getAllPdfFiles(dirPath, arrayOfFiles) {
  const files = fs.readdirSync(dirPath);
  arrayOfFiles = arrayOfFiles || [];
  
  files.forEach(function(file) {
    if (file.startsWith('.')) return; // Ignora cartelle nascoste come .DS_Store
    
    if (fs.statSync(dirPath + "/" + file).isDirectory()) {
      arrayOfFiles = getAllPdfFiles(dirPath + "/" + file, arrayOfFiles);
    } else {
      if (file.toLowerCase().endsWith('.pdf')) {
        arrayOfFiles.push(path.join(dirPath, file));
      }
    }
  });
  return arrayOfFiles;
}

async function startMigration() {
  if (!fs.existsSync(DRIVE_BASE_PATH)) {
    console.error(`Cartella non trovata: ${DRIVE_BASE_PATH}`);
    return;
  }

  const years = fs.readdirSync(DRIVE_BASE_PATH).filter(f => !f.startsWith('.'));
  console.log(`Trovate cartelle anni: ${years.join(', ')}`);

  let totalUploaded = 0;
  for (const year of years) {
    const yearDir = path.join(DRIVE_BASE_PATH, year);
    if (!fs.statSync(yearDir).isDirectory()) continue;

    // Scansione RICORSIVA per recuperare tutti i PDF in ogni sottomenu/cartella
    const filesPath = getAllPdfFiles(yearDir);
    console.log(`\n>>> Anno ${year}: Trovati ${filesPath.length} PDF da importare (includendo sottocartelle).`);
    
    // Processare in modo sequenziale per non spaccare il rate limit e la RAM
    for (const filePath of filesPath) {
      const file = path.basename(filePath); // Cattura il nome file originale
      const success = await uploadFile(year, file, filePath);
      if (success) totalUploaded++;
    }
  }

  console.log(`\n🎉 MIGRAZIONE COMPLETATA! Importati ${totalUploaded} atti.`);
}

startMigration();
