// scripts/exportar-terceirizada.cjs — pacote de imagens para a empresa terceirizada.
//
// Estrutura final (fora do repo):
//   <raiz>\EXPORTACAO TERCEIRIZADA\<Fornecedor>\<Produto>.<ext original>   + lista.csv
// Regras: só produtos com COALESCE(oculto,0)=0 e com capa; imagem ORIGINAL (sem marca d'água,
// sem recompressão, sem redimensionar) — nunca a versão de imagens-src/public quando ela
// puder ter marca d'água.
//
// Uso:
//   node scripts/exportar-terceirizada.cjs --simular            (somente relatório; não grava nada)
//   node scripts/exportar-terceirizada.cjs --simular --mapa <arquivo.json>
//   node scripts/exportar-terceirizada.cjs --gravar [--mapa <arquivo.json>]
//        --gravar: gera EXPORTACAO TERCEIRIZADA<Fornecedor><Produto>.<ext> + lista.csv, copiando o
//        original byte a byte (sem recompressão) e conferindo o MD5 de cada cópia. Recusa rodar se a
//        pasta de saída já tiver arquivos. Fica FORA do pacote o que está em fora-do-pacote.csv
//        (capas baixadas do Casoca e produtos sem original limpo).
//   node scripts/exportar-terceirizada.cjs --simular --so-fornecedor <Fornecedor>
//   node scripts/exportar-terceirizada.cjs --gravar   --so-fornecedor <Fornecedor>
//        --so-fornecedor: INCREMENTAL. Considera só esse fornecedor (nome como no relatório do --simular).
//        Com --gravar, copia SÓ os arquivos dele para EXPORTACAO TERCEIRIZADA<Fornecedor> e ACRESCENTA
//        as linhas dele ao fim de lista.csv. Não apaga nem regrava nada dos outros fornecedores. Recusa
//        rodar se a pasta do fornecedor já existir e não estiver vazia, ou se lista.csv já tiver linhas
//        dele. Antes de acrescentar, guarda uma cópia da lista.csv FORA do pacote (.._backup-lista-csv).
//        Mantém a conferência de MD5 de cada cópia.
//   node scripts/exportar-terceirizada.cjs --simular --revisao
//        --revisao: além do relatório, imprime o mapa de pastas e a análise de duplicados e grava
//        FORA do pacote: ..\_conferencia-similaridade\ (imagens lado a lado + indice.csv) e
//        ..\fora-do-pacote.csv. Nunca toca em EXPORTACAO TERCEIRIZADA.
//        --mapa: JSON { "<pasta do catálogo>": "<Fornecedor>" } guardado FORA do repo,
//        para sobrescrever o nome do fornecedor derivado do catálogo.
//
// IMPORTANTE (HANDOFF.local.md): este repo é público — nenhum nome de fornecedor pode ser
// escrito aqui. Os nomes vêm do banco/pastas em tempo de execução.
//
// Como achar o original de cada produto (ver relatório do --simular):
//   capa = primeira imagem de produtos.imagens (a mesma que o site mostra como capa).
//   URL do banco: /imagens/<pasta>/<resto>. O original limpo fica em
//   catalogos separados\<pasta>\imagens dos produtos\ e é achado por, nesta ordem:
//     1) caminho idêntico  <pasta>\imagens dos produtos\<resto>
//     2) mesmo nome de arquivo, único na árvore do catálogo
//     3) "pagNN-xxx"/"pagNN_xxx" -> arquivo "xxx" na subpasta "pag NN"
//     4) por conteúdo: bytes idênticos, ou mesmas dimensões + miniatura quase igual
//        (a cópia do site pode ter sido renomeada e ter marca d'água; o original é o da pasta do catálogo)
//   Imagens baixadas do Casoca (nome casoca-*) não têm original em 'catalogos separados': ficam
//   FORA do pacote e são listadas à parte para decisão.
//   Confere dimensões (largura x altura) com a cópia de imagens-src quando ela existe.

const fs   = require('fs')
const path = require('path')
const Database = require('better-sqlite3')
const sharp    = require('sharp')

const REPO = path.join(__dirname, '..')
const RAIZ = path.join(REPO, '..')
const SEP  = path.join(RAIZ, 'catalogos separados')
const SRC_SITE = path.join(REPO, 'imagens-src', 'imagens')
const SAIDA = path.join(RAIZ, 'EXPORTACAO TERCEIRIZADA')
const DB_PATH = path.join(REPO, 'database', 'catalogo.db')

const args = process.argv.slice(2)
const SIMULAR = args.includes('--simular')
const REVISAO = args.includes('--revisao')
const GRAVAR = args.includes('--gravar')
const DIR_CONF = path.join(RAIZ, '_conferencia-similaridade')
const CSV_FORA = path.join(RAIZ, 'fora-do-pacote.csv')
const iSo = args.indexOf('--so-fornecedor')
const SO_FORN = iSo >= 0 ? (args[iSo + 1] || '').trim() : null
if (iSo >= 0 && (!SO_FORN || SO_FORN.startsWith('--'))) { console.error('--so-fornecedor exige o nome do fornecedor.'); process.exit(1) }
if (SO_FORN && REVISAO) { console.error('--so-fornecedor não combina com --revisao.'); process.exit(1) }
const iMapa = args.indexOf('--mapa')
const MAPA = iMapa >= 0 ? JSON.parse(fs.readFileSync(args[iMapa + 1], 'utf8')) : {}

if (!SIMULAR && !GRAVAR) {
  console.error('Use --simular (relatório, não grava nada) ou --gravar (gera o pacote).')
  process.exit(1)
}

// ── utilidades ───────────────────────────────────────────────────────────────
const norm = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
const EXT_IMG = /\.(png|jpe?g|webp|gif|tif|tiff|bmp)$/i
const mb = b => (b / 1048576).toFixed(1) + ' MB'

function listarRec(dir, out = []) {
  let ents
  try { ents = fs.readdirSync(dir, { withFileTypes: true }) } catch { return out }
  for (const e of ents) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) listarRec(p, out)
    else if (EXT_IMG.test(e.name)) out.push(p)
  }
  return out
}

// Fornecedor derivado do nome do catálogo: tira o sufixo de ano/data/versão.
function derivarFornecedor(nomeCatalogo, pasta) {
  if (MAPA[pasta]) return MAPA[pasta]
  let s = nomeCatalogo.trim()
  let ant
  do {
    ant = s
    s = s.replace(/[\s_.\-–]*\d[\d.\-\/]*$/, '').trim()
    s = s.replace(/[\s_.\-–]+(jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)$/i, '').trim()
  } while (s !== ant && s)
  return (s || nomeCatalogo.trim()).replace(/\s+/g, ' ')
}

// Nome seguro no Windows. Retorna {nome, ajustes[]}
const INVALIDOS = /[\\/:*?"<>|]/g
const RESERVADOS = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
function nomeWindows(nome) {
  const ajustes = []
  let s = nome.replace(/[\u0000-\u001f]/g, '')
  if (INVALIDOS.test(s)) { ajustes.push('caracteres inválidos → "_"'); s = s.replace(INVALIDOS, '_') }
  const t = s.replace(/\s+/g, ' ').trim()
  if (t !== s) ajustes.push('espaços extras')
  s = t
  const t2 = s.replace(/[. ]+$/, '')
  if (t2 !== s) { ajustes.push('ponto/espaço no fim removido'); s = t2 }
  if (RESERVADOS.test(s)) { ajustes.push('nome reservado → sufixo "_"'); s += '_' }
  if (!s) { ajustes.push('nome vazio'); s = '_sem-nome' }
  return { nome: s, ajustes }
}

// ── índice dos originais (catalogos separados) ───────────────────────────────
const topos = fs.existsSync(SEP) ? fs.readdirSync(SEP, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name) : []
const cacheArvore = new Map()
function arvore(top) {
  if (!cacheArvore.has(top)) {
    const base = path.join(SEP, top)
    const arqs = listarRec(base)
    const porNome = new Map()
    for (const f of arqs) {
      const k = path.basename(f).toLowerCase()
      if (!porNome.has(k)) porNome.set(k, [])
      porNome.get(k).push(f)
    }
    cacheArvore.set(top, { base, arqs, porNome })
  }
  return cacheArvore.get(top)
}

// Árvores candidatas de uma pasta de catálogo: mesma pasta (ignorando acento/caixa)
// ou pasta de topo que contém uma subpasta com o nome do catálogo (ex.: duas linhas no mesmo PDF).
function arvoresDoCatalogo(pasta) {
  const n = norm(pasta)
  const res = topos.filter(t => norm(t) === n)
  for (const t of topos) {
    if (res.includes(t)) continue
    const ps = path.join(SEP, t, 'imagens dos produtos', pasta)
    if (fs.existsSync(ps)) res.push(t)
  }
  return res
}

const metaCache = new Map()
async function dims(f) {
  if (!metaCache.has(f)) {
    try { const m = await sharp(f).metadata(); metaCache.set(f, `${m.width}x${m.height}`) }
    catch { metaCache.set(f, null) }
  }
  return metaCache.get(f)
}

// 4) por conteúdo: a cópia do site (imagens-src) foi renomeada na importação e pode ter
//    marca d'água. Acha o original da pasta do catálogo com: (a) bytes idênticos, ou
//    (b) mesmas dimensões e miniatura 32x32 quase igual (a marca d'água é só um canto).
const crypto = require('crypto')
const hashCache = new Map(), thumbCache = new Map()
const md5 = f => { if (!hashCache.has(f)) hashCache.set(f, crypto.createHash('md5').update(fs.readFileSync(f)).digest('hex')); return hashCache.get(f) }
async function thumb(f) {
  if (!thumbCache.has(f)) {
    try { thumbCache.set(f, await sharp(f).resize(32, 32, { fit: 'fill' }).greyscale().raw().toBuffer()) }
    catch { thumbCache.set(f, null) }
  }
  return thumbCache.get(f)
}
const LIMIAR_SIMILAR = 6   // diferença média absoluta (0-255) aceita
async function acharPorConteudo(tops, siteFile) {
  const dSite = await dims(siteFile)
  if (!dSite) return null
  const cands = []
  for (const t of tops) for (const f of arvore(t).arqs) if (await dims(f) === dSite) cands.push(f)
  if (!cands.length) return null
  const hSite = md5(siteFile)
  const igual = cands.find(f => md5(f) === hSite)
  if (igual) return { arquivo: igual, metodo: 'conteudo-identico', d: 0 }
  const ts = await thumb(siteFile)
  if (!ts) return null
  const pont = []
  for (const f of cands) {
    const tf = await thumb(f); if (!tf) continue
    let s = 0; for (let i = 0; i < ts.length; i++) s += Math.abs(ts[i] - tf[i])
    pont.push({ f, d: s / ts.length })
  }
  pont.sort((a, b) => a.d - b.d)
  if (!pont.length) return null
  if (pont[0].d > LIMIAR_SIMILAR) return { recusa: 'recusado-acima-do-limiar', melhor: pont[0].f, d: pont[0].d }
  if (pont[1] && pont[1].d < pont[0].d * 2 + 1 && md5(pont[1].f) !== md5(pont[0].f))   // ambíguo
    return { recusa: 'recusado-ambiguo', melhor: pont[0].f, d: pont[0].d, segundo: pont[1].d }
  return { arquivo: pont[0].f, metodo: 'similaridade', d: pont[0].d }
}

// Acha o original limpo. Retorna { arquivo, metodo, aviso } ou { arquivo:null, motivo }
async function acharOriginal(pasta, resto) {
  const tops = arvoresDoCatalogo(pasta)
  const siteFile = path.join(SRC_SITE, pasta, resto)
  const base = path.basename(resto)
  const rel = resto.split('/').join(path.sep)
  let achado = null, metodo = null, dif = null, recusaC = null

  for (const t of tops) {
    const { base: raiz, arqs, porNome } = arvore(t)
    // 1) caminho idêntico
    for (const cand of [path.join(raiz, 'imagens dos produtos', rel), path.join(raiz, 'imagens dos produtos', pasta, rel), path.join(raiz, rel)]) {
      if (fs.existsSync(cand)) { achado = cand; metodo = 'caminho'; break }
    }
    if (achado) break
    // 2) mesmo nome, único
    const porB = porNome.get(base.toLowerCase()) || []
    if (porB.length === 1) { achado = porB[0]; metodo = 'nome'; break }
    // 3) pagNN-xxx / pagNN_xxx
    const m = base.match(/^pag\s*0*(\d+)[-_ ]+(.+)$/i)
    if (m) {
      const n = m[1], resta = m[2].toLowerCase()
      const c = arqs.filter(f => path.basename(f).toLowerCase() === resta &&
        new RegExp(`^pag\\s*0*${n}(\\D|$)`, 'i').test(path.basename(path.dirname(f))))
      if (c.length === 1) { achado = c[0]; metodo = 'pagNN'; break }
    }
  }
  if (!achado && fs.existsSync(siteFile) && tops.length) {
    const c = await acharPorConteudo(tops, siteFile)
    if (c && c.arquivo) { achado = c.arquivo; metodo = c.metodo; dif = c.d }
    else if (c) recusaC = c
  }
  if (!achado) {
    const existeSite = fs.existsSync(siteFile)
    const casoca = existeSite && /^casoca-/i.test(base)
    if (recusaC) return { arquivo: null, siteFile, existeSite, conf: { metodo: recusaC.recusa, d: recusaC.d, original: recusaC.melhor, site: siteFile },
      motivo: `similaridade recusada (${recusaC.recusa === 'recusado-ambiguo' ? 'ambígua: dois originais parecidos' : 'diferença ' + recusaC.d.toFixed(1) + ' acima do limiar ' + LIMIAR_SIMILAR})` }
    return { arquivo: null, casoca, motivo: casoca ? 'imagem baixada do Casoca (sem marca CSM, mas fonte externa; sem original em "catalogos separados")'
      : tops.length ? 'original não localizado na pasta do catálogo' : 'catálogo sem pasta em "catalogos separados"', existeSite }
  }
  let aviso = null
  if (metodo !== 'caminho' && fs.existsSync(siteFile)) {
    const [a, b] = [await dims(achado), await dims(siteFile)]
    if (a && b && a !== b) aviso = `dimensões diferem (original ${a} × site ${b})`
  }
  if (aviso) return { arquivo: null, motivo: aviso, existeSite: true, conf: { metodo: 'recusado-dimensoes', d: null, original: achado, site: siteFile } }
  return { arquivo: achado, metodo, d: dif, siteFile }
}

// ── revisão (--revisao) ──────────────────────────────────────────────────────
const csvCel = v => { const t = v == null ? '' : String(v); return /[;"\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t }
const escreveCsv = (arq, cab, linhas) =>
  fs.writeFileSync(arq, '\uFEFF' + [cab, ...linhas].map(l => l.map(csvCel).join(';')).join('\r\n') + '\r\n', 'utf8')
const LIMIAR_DUP = 2   // diferença média (0-255) para considerar a mesma capa

async function mesmaCapa(a, b) {
  if (md5(a.origem) === md5(b.origem)) return true
  const [da, db] = [await dims(a.origem), await dims(b.origem)]
  if (!da || da !== db) return false
  const [ta, tb] = [await thumb(a.origem), await thumb(b.origem)]
  if (!ta || !tb) return false
  let s = 0; for (let i = 0; i < ta.length; i++) s += Math.abs(ta[i] - tb[i])
  return s / ta.length <= LIMIAR_DUP
}

async function lado(arq) {
  return sharp(arq, { failOn: 'none' }).flatten({ background: '#ffffff' })
    .resize({ width: 700, height: 700, fit: 'contain', background: '#ffffff' }).png().toBuffer()
}

// Agrupa por (pasta, nome) e decide o nome final. Grupo (a): mesma capa → só o menor id sai
// (os demais ficam com repetidoDe). Grupo (b): capas diferentes → sufixo " (2)", " (3)" pela ordem do id.
async function resolverDuplicados(exportar) {
  const grp = new Map()
  for (const e of exportar) {
    const k = e.forn + '\u0000' + e.nomeBase.toLowerCase()
    if (!grp.has(k)) grp.set(k, [])
    grp.get(k).push(e)
  }
  const gA = [], gB = [], gAB = []
  let repetidos = 0, comSufixo = 0
  for (const g of [...grp.values()].filter(g => g.length > 1)) {
    g.sort((a, b) => a.id - b.id)
    const clusters = []
    for (const e of g) {
      let ok = false
      for (const c of clusters) if (await mesmaCapa(c[0], e)) { c.push(e); ok = true; break }
      if (!ok) clusters.push([e])
    }
    const temRep = clusters.some(c => c.length > 1), variasImg = clusters.length > 1
    for (const c of clusters) repetidos += c.length - 1
    if (variasImg) comSufixo += clusters.length - 1
    const info = { forn: g[0].forn, nome: g[0].nomeBase, clusters }
    if (temRep && variasImg) gAB.push(info); else if (temRep) gA.push(info); else gB.push(info)
    // proposta, para a gravação: representante = menor id de cada cluster
    clusters.sort((x, y) => x[0].id - y[0].id).forEach((c, i) => {
      c[0].nomeFinal = i === 0 ? c[0].nomeBase : `${c[0].nomeBase} (${i + 1})`
      for (const outro of c.slice(1)) outro.repetidoDe = c[0].id
    })
  }
  return { gA, gB, gAB, repetidos, comSufixo }
}

async function revisao({ exportar, semOriginal, conf, cats }) {
  const hr = t => console.log('\n=== ' + t + ' ===')

  // 1) mapa de pastas
  hr('1) MAPA DE PASTAS (catálogos exportáveis)')
  const catsExp = new Map()
  for (const e of exportar) if (!catsExp.has(e.catalogoId)) catsExp.set(e.catalogoId, { nome: e.catalogo, pasta: e.forn, n: 0 })
  for (const e of exportar) catsExp.get(e.catalogoId).n++
  console.log('id catálogo | nome atual | pasta proposta | produtos')
  for (const [id, c] of [...catsExp].sort((a, b) => a[1].pasta.localeCompare(b[1].pasta, 'pt') || a[0] - b[0]))
    console.log(`${String(id).padStart(3)} | ${c.nome} | ${nomeWindows(c.pasta).nome} | ${c.n}`)
  console.log(`Catálogos exportáveis: ${catsExp.size} → pastas: ${new Set([...catsExp.values()].map(c => c.pasta)).size}`)

  // 2) duplicados
  hr('2) DUPLICADOS (só entre exportáveis)')
  const { gA, gB, gAB, repetidos, comSufixo } = await resolverDuplicados(exportar)
  const total = gA.length + gB.length + gAB.length
  console.log(`Grupos de nome repetido: ${total}`)
  console.log(`  (a) só mesma capa: ${gA.length} grupos | (b) só capas diferentes: ${gB.length} grupos | ambos no mesmo nome: ${gAB.length} grupos`)
  console.log(`  Produtos do grupo (a) que seriam omitidos (mantém o menor id): ${repetidos}`)
  console.log(`  Produtos do grupo (b) que ganhariam sufixo " (2)", " (3)": ${comSufixo}`)
  const mostra = (titulo, lista) => {
    console.log(`\n(${titulo}) — 10 exemplos:`)
    for (const x of lista.slice(0, 10)) {
      console.log(`  ${x.forn} | "${x.nome}" | ` + x.clusters.map(c => c.length > 1
        ? `[mesma capa: ids ${c.map(e => e.id).join(', ')} → exporta só ${c[0].id}]`
        : `[id ${c[0].id} → "${c[0].nomeFinal}"]`).join(' '))
    }
  }
  mostra('a) mesmo nome e mesma capa', gA)
  mostra('b) mesmo nome, imagens diferentes', gB)
  if (gAB.length) mostra('a+b) mesmo nome: parte com a mesma capa e parte com capas diferentes', gAB)

  // 3) conferência da similaridade
  hr('3) CONFERÊNCIA DA SIMILARIDADE')
  fs.mkdirSync(DIR_CONF, { recursive: true })
  const linhas = []
  const usados = new Set()
  let ok = 0, erro = 0
  for (const c of conf.sort((a, b) => a.id - b.id)) {
    let nomeImg = `${c.id}-${nomeWindows(c.forn).nome}.jpg`
    if (usados.has(nomeImg)) nomeImg = `${c.id}-${nomeWindows(c.forn).nome}-2.jpg`
    usados.add(nomeImg)
    try {
      const [L, R] = [await lado(c.site), await lado(c.original)]
      await sharp({ create: { width: 1410, height: 700, channels: 3, background: '#777777' } })
        .composite([{ input: L, left: 0, top: 0 }, { input: R, left: 710, top: 0 }])
        .jpeg({ quality: 82 }).toFile(path.join(DIR_CONF, nomeImg))
      ok++
    } catch (e) { erro++; nomeImg = 'ERRO: ' + e.message }
    linhas.push([c.id, c.forn, c.nome, c.d == null ? '' : c.d.toFixed(2).replace('.', ','), c.metodo, nomeImg, c.original, c.site])
  }
  escreveCsv(path.join(DIR_CONF, 'indice.csv'), ['id', 'fornecedor', 'nome', 'diferenca', 'metodo', 'imagem', 'original_escolhido', 'copia_do_site'], linhas)
  const porMetodo = {}; for (const c of conf) porMetodo[c.metodo] = (porMetodo[c.metodo] || 0) + 1
  console.log('Casos:', JSON.stringify(porMetodo), '| imagens geradas:', ok, '| erros:', erro)
  console.log('Pasta:', DIR_CONF)

  // 4) fora do pacote
  hr('4) FORA DO PACOTE')
  escreveCsv(CSV_FORA, ['fornecedor', 'id', 'nome', 'motivo'],
    semOriginal.map(x => [x.forn, x.id, x.nome, x.motivo]))
  console.log('Arquivo:', CSV_FORA, '| linhas:', semOriginal.length,
    `(Casoca: ${semOriginal.filter(x => x.casoca).length}, sem original limpo: ${semOriginal.filter(x => !x.casoca).length})`)
}

// ── gravação (--gravar) ──────────────────────────────────────────────────────
async function gravar({ exportar }) {
  console.log('\n=== GRAVAÇÃO ===')
  const CSV_LISTA = path.join(SAIDA, 'lista.csv')
  if (SO_FORN) {
    // modo incremental: o pacote já existe; só pode haver conflito dentro da pasta do próprio fornecedor
    if (!exportar.length) { console.error('Abortado: nenhum produto exportável para o fornecedor "' + SO_FORN + '".'); process.exit(2) }
    if (!fs.existsSync(CSV_LISTA)) { console.error('Abortado: lista.csv não existe em ' + SAIDA); process.exit(2) }
    const pastaForn = path.join(SAIDA, nomeWindows(exportar[0].forn).nome)
    if (fs.existsSync(pastaForn) && fs.readdirSync(pastaForn).length) {
      console.error('Abortado: a pasta do fornecedor já existe e não está vazia: ' + pastaForn); process.exit(2)
    }
    const nomeCsv = nomeWindows(exportar[0].forn).nome + path.sep
    if (fs.readFileSync(CSV_LISTA, 'utf8').split(/\r?\n/).some(l => l.split(';')[5] && l.split(';')[5].startsWith(nomeCsv))) {
      console.error('Abortado: lista.csv já contém linhas desse fornecedor.'); process.exit(2)
    }
  } else if (fs.existsSync(SAIDA) && fs.readdirSync(SAIDA).length) {
    console.error('Abortado: a pasta de saída já existe e não está vazia: ' + SAIDA)
    process.exit(2)
  }
  const dup = await resolverDuplicados(exportar)
  console.log(`Duplicados: ${dup.gA.length + dup.gB.length + dup.gAB.length} grupos | omitidos por mesma capa: ${dup.repetidos} | com sufixo: ${dup.comSufixo}`)

  // plano + pré-checagem (nada é gravado se algo falhar aqui)
  const plano = []
  const vistos = new Map()
  for (const e of exportar) {
    if (e.repetidoDe) continue
    const pasta = nomeWindows(e.forn).nome
    const nomeFinal = e.nomeFinal || e.nomeBase
    const rel = path.join(pasta, nomeFinal + path.extname(e.origem))
    const dest = path.join(SAIDA, rel)
    const k = rel.toLowerCase()
    if (vistos.has(k)) { console.error(`Abortado: nome final repetido: ${rel} (ids ${vistos.get(k)} e ${e.id})`); process.exit(2) }
    vistos.set(k, e.id)
    if (dest.length > 240) { console.error('Abortado: caminho longo demais: ' + dest); process.exit(2) }
    if (!fs.existsSync(e.origem)) { console.error('Abortado: original ausente: ' + e.origem); process.exit(2) }
    plano.push({ e, rel, dest })
  }
  console.log('Itens a gravar:', plano.length)

  const hashArq = f => crypto.createHash('md5').update(fs.readFileSync(f)).digest('hex')
  let bytes = 0
  const falhas = []
  const linhas = []
  for (const { e, rel, dest } of plano) {
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.copyFileSync(e.origem, dest, fs.constants.COPYFILE_EXCL)
    const okTam = fs.statSync(dest).size === fs.statSync(e.origem).size
    const okHash = okTam && hashArq(dest) === hashArq(e.origem)
    if (!okHash) { falhas.push({ id: e.id, rel }); continue }
    bytes += fs.statSync(dest).size
    linhas.push([e.forn, e.catalogo, e.id, e.nomeOrig, e.categoria, rel])
  }
  if (SO_FORN) {
    if (falhas.length) { console.error('FALHAS (lista.csv NÃO foi alterada):', JSON.stringify(falhas)); process.exit(1) }
    // cópia de segurança da lista FORA do pacote, depois só acrescenta ao fim (sem BOM, sem tocar nas linhas existentes)
    const bkDir = path.join(RAIZ, '_backup-lista-csv')
    fs.mkdirSync(bkDir, { recursive: true })
    const bk = path.join(bkDir, 'lista.' + new Date().toISOString().replace(/[:.]/g, '-') + '.csv')
    fs.copyFileSync(CSV_LISTA, bk, fs.constants.COPYFILE_EXCL)
    const antes = fs.readFileSync(CSV_LISTA)
    const novas = linhas.map(l => l.map(csvCel).join(';')).join('\r\n') + '\r\n'
    const sep = antes.length && !antes.slice(-2).equals(Buffer.from('\r\n')) ? '\r\n' : ''
    fs.appendFileSync(CSV_LISTA, sep + novas, 'utf8')
    const depois = fs.readFileSync(CSV_LISTA)
    if (!depois.slice(0, antes.length).equals(antes)) { console.error('ERRO: conteúdo anterior da lista.csv foi alterado! Restaure: ' + bk); process.exit(1) }
    console.log('lista.csv: +' + linhas.length + ' linhas (backup em ' + bk + ')')
  } else escreveCsv(CSV_LISTA, ['fornecedor', 'catalogo', 'id', 'produto', 'categoria', 'arquivo'], linhas)

  // conferência final: tudo que está na lista existe e tem o MD5 do original
  const porId = new Map(plano.map(p => [p.e.id, p]))
  let conferidos = 0
  for (const l of linhas) {
    const p = porId.get(l[2])
    if (fs.existsSync(p.dest) && hashArq(p.dest) === hashArq(p.e.origem)) conferidos++
  }
  const arquivos = SO_FORN ? listarRec(path.join(SAIDA, nomeWindows(exportar[0].forn).nome)).length : listarRec(SAIDA).length
  console.log(`Copiados: ${linhas.length} | MD5 conferido: ${conferidos} | falhas: ${falhas.length} | imagens na pasta: ${arquivos} | tamanho: ${mb(bytes)}`)
  console.log('Pastas:', new Set(linhas.map(l => l[5].split(path.sep)[0])).size)
  if (falhas.length) { console.error('FALHAS:', JSON.stringify(falhas)); process.exitCode = 1 }
  console.log('Saída:', SAIDA)
  console.log('Lista:', path.join(SAIDA, 'lista.csv'))
}

// ── principal ────────────────────────────────────────────────────────────────
;(async () => {
  const db = new Database(DB_PATH, { readonly: true })
  const cats = new Map(db.prepare('SELECT id, nome, pasta FROM catalogos').all().map(c => [c.id, c]))
  const produtos = db.prepare(`
    SELECT p.id, p.catalogo_id, p.nome, p.categoria, p.imagens
    FROM produtos p
    WHERE COALESCE(p.oculto,0)=0
    ORDER BY p.catalogo_id, p.id`).all()
  db.close()

  const semCapa = [], semOriginal = [], exportar = [], conf = []
  const metodos = {}

  for (const p of produtos) {
    const cat = cats.get(p.catalogo_id)
    const forn = derivarFornecedor(cat.nome, cat.pasta)
    let imgs = []
    try { imgs = JSON.parse(p.imagens || '[]') } catch {}
    if (!imgs.length) { semCapa.push({ forn, id: p.id, nome: p.nome }); continue }

    const url = decodeURIComponent(imgs[0])
    const m = url.match(/^\/imagens\/([^/]+)\/(.+)$/)
    if (!m) { semOriginal.push({ forn, id: p.id, nome: p.nome, motivo: 'URL da capa em formato desconhecido: ' + url }); continue }
    // imagem do site vinda de uma subpasta "recortadas" (PNG sem fundo): o original do pacote é o de
    // "imagens dos produtos" no mesmo caminho relativo, sem o prefixo "recortadas/" (nunca o recortado)
    const r = await acharOriginal(m[1], m[2].replace(/^recortadas[\\/]/i, ''))
    if (!r.arquivo) {
      semOriginal.push({ forn, id: p.id, nome: p.nome, motivo: r.motivo + (r.existeSite ? ' (só existe a cópia do site, possivelmente com marca d\'água)' : ''), sitesoh: r.existeSite, casoca: r.casoca })
      if (r.conf) conf.push({ id: p.id, forn, nome: p.nome, ...r.conf })
      continue
    }
    metodos[r.metodo] = (metodos[r.metodo] || 0) + 1
    if (r.metodo === 'similaridade') conf.push({ id: p.id, forn, nome: p.nome, metodo: 'similaridade', d: r.d, original: r.arquivo, site: r.siteFile })
    const ext = path.extname(r.arquivo)
    const { nome, ajustes } = nomeWindows(p.nome)
    exportar.push({ forn, catalogoId: cat.id, nomeBase: nome, catalogo: cat.nome, pasta: cat.pasta, id: p.id, nomeOrig: p.nome, categoria: p.categoria || '', origem: r.arquivo, nomeArq: nome + ext, ajustes, tam: fs.statSync(r.arquivo).size })
  }

  // ── marcas com mais de um catálogo → mesma pasta ─────────────────────────────
  // Regra: se o nome de uma pasta começa com o nome de outra + espaço (ex.: "X Concept" e "X"),
  // a mais longa vai para a mais curta. Só entre fornecedores exportáveis.
  const nomesForn = [...new Set(exportar.map(e => e.forn))].sort((a, b) => a.length - b.length)
  const mapaMarca = new Map()
  for (const n of nomesForn) {
    const raiz = nomesForn.find(m => m !== n && n.toLowerCase().startsWith(m.toLowerCase() + ' '))
    if (raiz) mapaMarca.set(n, mapaMarca.get(raiz) || raiz)
  }
  const aplicaMarca = o => { if (mapaMarca.has(o.forn)) o.forn = mapaMarca.get(o.forn) }
  ;[exportar, semOriginal, semCapa, conf].forEach(l => l.forEach(aplicaMarca))

  if (SO_FORN) {
    const alvo = SO_FORN.toLowerCase()
    const existe = new Set([...exportar, ...semOriginal, ...semCapa].map(o => o.forn))
    const nomeReal = [...existe].find(n => n.toLowerCase() === alvo)
    if (!nomeReal) { console.error('Fornecedor "' + SO_FORN + '" não encontrado. Disponíveis: ' + [...existe].sort().join(', ')); process.exit(2) }
    for (const l of [exportar, semOriginal, semCapa, conf]) { const k = l.filter(o => o.forn === nomeReal); l.length = 0; l.push(...k) }
    console.log('Modo incremental: somente o fornecedor "' + nomeReal + '" (' + exportar.length + ' produtos exportáveis).')
  }
  if (GRAVAR) { await gravar({ exportar }); return }

  // ── relatório ──────────────────────────────────────────────────────────────
  const hr = t => console.log('\n=== ' + t + ' ===')
  const porForn = new Map()
  for (const e of exportar) {
    if (!porForn.has(e.forn)) porForn.set(e.forn, { n: 0, bytes: 0, cats: new Set() })
    const f = porForn.get(e.forn); f.n++; f.bytes += e.tam; f.cats.add(e.catalogo)
  }

  console.log('SIMULAÇÃO — nada foi criado ou copiado' + (REVISAO ? ' no pacote (a revisão grava só em _conferencia-similaridade e fora-do-pacote.csv).' : '.'))
  console.log('Produtos visíveis (oculto=0):', produtos.length)
  hr('RESUMO')
  console.log('Fornecedores com ao menos 1 produto exportável:', porForn.size)
  console.log('Produtos que seriam exportados:', exportar.length)
  console.log('Produtos sem capa:', semCapa.length)
  const semCasoca = semOriginal.filter(x => !x.casoca), soCasoca = semOriginal.filter(x => x.casoca)
  console.log('Produtos com capa mas sem original limpo:', semCasoca.length,
    `(${semCasoca.filter(x => x.sitesoh).length} só têm a cópia do site, possivelmente com marca d'água)`)
  console.log('Produtos cuja capa é imagem baixada do Casoca (fora do pacote, decisão pendente):', soCasoca.length)
  console.log('Como o original foi achado:', JSON.stringify(metodos))
  console.log('Tamanho total estimado:', mb(exportar.reduce((s, e) => s + e.tam, 0)))

  hr('EXPORTÁVEIS POR FORNECEDOR')
  for (const [f, v] of [...porForn].sort((a, b) => a[0].localeCompare(b[0], 'pt'))) {
    console.log(`${f.padEnd(34)} ${String(v.n).padStart(4)} produtos  ${mb(v.bytes).padStart(10)}${v.cats.size > 1 ? '  (' + v.cats.size + ' catálogos)' : ''}`)
  }

  hr('MAPA CATÁLOGO → FORNECEDOR (conferir; sobrescreva com --mapa se precisar)')
  const mapaCat = new Map()
  for (const c of cats.values()) mapaCat.set(c.nome, derivarFornecedor(c.nome, c.pasta))
  for (const [c, f] of [...mapaCat].sort()) if (c !== f) console.log(`${c}  →  ${f}`)

  hr('CAPA BAIXADA DO CASOCA (fora do pacote; só existe em imagens-src)')
  const sc2 = {}
  for (const x of soCasoca) sc2[x.forn] = (sc2[x.forn] || 0) + 1
  console.log('Por fornecedor:', JSON.stringify(sc2))

  hr('SEM ORIGINAL LIMPO (fornecedor | id | nome | motivo)')
  const so = {}
  for (const x of semCasoca) so[x.forn] = (so[x.forn] || 0) + 1
  console.log('Por fornecedor:', JSON.stringify(so))
  for (const x of semCasoca.slice(0, 60)) console.log(`${x.forn} | ${x.id} | ${x.nome} | ${x.motivo}`)
  if (semCasoca.length > 60) console.log(`… e mais ${semCasoca.length - 60} (lista completa: --simular --completo)`)
  if (args.includes('--completo')) for (const x of semCasoca.slice(60)) console.log(`${x.forn} | ${x.id} | ${x.nome} | ${x.motivo}`)

  hr('NOMES DUPLICADOS NO MESMO FORNECEDOR (não resolvido)')
  const grp = new Map()
  for (const e of exportar) {
    const k = e.forn + '\u0000' + e.nomeArq.toLowerCase()
    if (!grp.has(k)) grp.set(k, [])
    grp.get(k).push(e)
  }
  const dups = [...grp.values()].filter(g => g.length > 1)
  console.log('Grupos duplicados:', dups.length, '— produtos envolvidos:', dups.reduce((s, g) => s + g.length, 0))
  for (const g of dups.slice(0, 40)) console.log(`${g[0].forn} | "${g[0].nomeArq}" | ids ${g.map(x => x.id).join(', ')}`)
  if (dups.length > 40) console.log(`… e mais ${dups.length - 40}`)

  hr('NOMES COM CARACTERES INVÁLIDOS NO WINDOWS / AJUSTADOS')
  const aj = exportar.filter(e => e.ajustes.length)
  console.log('Total:', aj.length)
  for (const e of aj.slice(0, 40)) console.log(`${e.forn} | id ${e.id} | "${e.nomeOrig}" → "${e.nomeArq}" (${e.ajustes.join('; ')})`)
  if (aj.length > 40) console.log(`… e mais ${aj.length - 40}`)

  hr('CAMINHOS LONGOS (> 240 caracteres)')
  const longos = exportar.filter(e => path.join(SAIDA, nomeWindows(e.forn).nome, e.nomeArq).length > 240)
  console.log('Total:', longos.length)

  hr('5 EXEMPLOS DE CAMINHO FINAL')
  const passo = Math.max(1, Math.floor(exportar.length / 5))
  for (let i = 0; i < 5 && i * passo < exportar.length; i++) {
    const e = exportar[i * passo]
    console.log(path.join(SAIDA, nomeWindows(e.forn).nome, e.nomeArq))
  }

  if (REVISAO) await revisao({ exportar, semOriginal, conf, cats })

  hr('PRODUTOS SEM CAPA (por fornecedor)')
  const sc = {}
  for (const x of semCapa) sc[x.forn] = (sc[x.forn] || 0) + 1
  console.log('Total:', semCapa.length)
  console.log(JSON.stringify(sc))
})()
