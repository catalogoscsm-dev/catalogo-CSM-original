// Importa CASA A 2025 — Lote 1b: troca conjuntos de imagens (6051, 6052, 6054, 6062, 6064), atualiza Banqueta Duma e cria Banqueta Duma Giratória.
// Uso: node scripts/importar-casaa-lote1b.cjs   (depois: npm run validar-dimensoes && npm run export-data)
// Remove os webp hasheados antigos desses produtos em public/img (o export-data pula arquivo existente e manteria a imagem velha).
const Database = require('better-sqlite3')
const fs = require('fs'), path = require('path')

const ROOT = path.join(__dirname, '..')
const SRC  = 'C:/Users/joao.miguel/Documents/PROJETOS CSM/catalogos/catalogos separados/CASA A 2025/imagens dos produtos'
const j = JSON.parse(fs.readFileSync(path.join(SRC, 'casaa.json'), 'utf8'))
const NOMES = ['Cadeira Luar','Cadeira Asas','Mesa Lateral Scala','Cadeira Viana','Cadeira Duma','Banqueta Duma','Banqueta Duma Giratória']
j.produtos = j.produtos.filter(p => NOMES.includes(p.importar.nome))
if (j.produtos.length !== NOMES.length) { console.log('faltam produtos no JSON'); process.exit(1) }
console.log('produtos do lote:', j.produtos.length)
const CAT_NOME = 'CASA A 2025', PASTA = 'CASA A 2025' // catálogo já existe no banco (id 17, só com registros de OCR sem foto)
const DEST = path.join(ROOT, 'imagens-src', 'imagens', PASTA)
const ORDEM = ['capa', ...Array.from({ length: 9 }, (_, n) => 'galeria-0' + (n + 1))] // capa, galeria-01, 02… (só as listadas no JSON)
const stamp = new Date().toISOString().replace(/[:.]/g, '-')

const db = new Database(path.join(ROOT, 'database/catalogo.db'))
const cats = new Set(db.prepare('select distinct categoria c from produtos where categoria is not null').all().map(r => r.c))
const NOVAS = [] // nenhuma categoria nova
const faltam = [...new Set(j.produtos.map(p => p.importar.categoria))].filter(c => !cats.has(c) && !NOVAS.includes(c))
if (faltam.length) { console.log('CATEGORIAS INEXISTENTES:', faltam); process.exit(1) }
for (const p of j.produtos) if (!Array.isArray(p.importar.texto_livre) || p.importar.texto_livre.length < 2 || p.importar.texto_livre.length > 3) { console.log('texto_livre fora de 2-3 itens:', p.nome); process.exit(1) }

// backups
fs.mkdirSync(path.join(ROOT, 'backups'), { recursive: true })
fs.copyFileSync(path.join(ROOT, 'data/static-data.json'), path.join(ROOT, `backups/static-data.${stamp}.json`))
db.pragma('wal_checkpoint(TRUNCATE)')
fs.copyFileSync(path.join(ROOT, 'database/catalogo.db'), path.join(ROOT, `backups/catalogo.${stamp}.db`))

const urlOf = arq => '/imagens/' + [PASTA, ...arq.split('/')].map(encodeURIComponent).join('/')
const faltando = []
const rows = j.produtos.map(p => {
  const imgs = []
  for (const k of ORDEM.filter(k => p.imagens[k])) {
    const arq = `${p.pasta}/${p.imagens[k].arquivo}`
    const from = path.join(SRC, arq)
    if (!fs.existsSync(from)) { faltando.push(arq); continue }
    const to = path.join(DEST, arq)
    fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to)
    imgs.push(urlOf(arq))
  }
  const i = p.importar
  return { imgs, row: { nome: i.nome, categoria: i.categoria, descricao: i.descricao, material: i.material,
    acabamento: i.acabamento, dimensoes: i.dimensoes, texto_livre: i.texto_livre.join('\n'), pagina: p.paginas[0] } }
})

require('./_dimensoes-guard.cjs').assertDimensoes(rows.map(r => r.row)) // aborta antes de gravar se dimensões fora do formato (docs/FORMATO-DIMENSOES.md)
let cat = db.prepare('select id from catalogos where pasta=?').get(PASTA)
const res = []
const crypto = require('crypto')
const antigas = new Set()
for (const r of rows) { const ex = db.prepare('select imagens from produtos where catalogo_id=17 and nome=?').get(r.row.nome); if (ex) for (const u of JSON.parse(ex.imagens || '[]')) antigas.add(u) }
db.transaction(() => {
  if (!cat) { cat = { id: db.prepare('insert into catalogos (nome,pasta,ano) values (?,?,?)').run(CAT_NOME, PASTA, 2026).lastInsertRowid }; console.log('catálogo criado id', cat.id) }
  const sel = db.prepare('select id from produtos where catalogo_id=? and nome=?')
  const ins = db.prepare(`insert into produtos (catalogo_id,nome,descricao,material,dimensoes,acabamento,pagina,texto_livre,imagens,categoria)
    values (@catalogo_id,@nome,@descricao,@material,@dimensoes,@acabamento,@pagina,@texto_livre,@imagens,@categoria)`)
  const upd = db.prepare(`update produtos set descricao=@descricao,material=@material,dimensoes=@dimensoes,acabamento=@acabamento,
    pagina=@pagina,texto_livre=@texto_livre,imagens=@imagens,categoria=@categoria where id=@id`)
  for (const r of rows) {
    const d = { ...r.row, catalogo_id: cat.id, imagens: JSON.stringify(r.imgs) }
    const ex = sel.get(cat.id, r.row.nome)
    if (ex) { upd.run({ ...d, id: ex.id }); res.push([ex.id, r.row.nome, 'atualizado', r.imgs.length]) }
    else { const id = ins.run(d).lastInsertRowid; res.push([id, r.row.nome, 'inserido', r.imgs.length]) }
  }
})()
db.close()
let apagados = 0
for (const u of antigas) { const f = path.join(ROOT, 'public/img', crypto.createHash('sha256').update(u).digest('hex').slice(0, 12) + '.webp'); if (fs.existsSync(f)) { fs.unlinkSync(f); apagados++ } }
console.log('webp antigos apagados:', apagados)
console.log(res, '| arquivos ausentes:', faltando, '| sem foto:', rows.filter(r => !r.imgs.length).length)
