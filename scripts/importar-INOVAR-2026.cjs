// Importa INOVAR 2026 (28 produtos) de inovar.json, bloco "importar". Uso: node scripts/importar-INOVAR-2026.cjs
// Cria o catálogo se não existir; casa por catalogo_id + nome (idempotente). Imagens: capa primeiro, depois galeria-NN.
const Database = require('better-sqlite3')
const fs = require('fs'), path = require('path')

const ROOT = path.join(__dirname, '..')
const PASTA = 'INOVAR 2026'
const SRC = `C:/Users/joao.miguel/Documents/PROJETOS CSM/catalogos/catalogos separados/${PASTA}/imagens dos produtos`
const j = JSON.parse(fs.readFileSync(path.join(SRC, '..', 'inovar.json'), 'utf8'))
if (j.produtos.length !== 28) { console.log('esperado 28 produtos, achei', j.produtos.length); process.exit(1) }
const DEST = path.join(ROOT, 'imagens-src', 'imagens', PASTA)
const ORDEM = ['capa', ...Array.from({ length: 9 }, (_, n) => 'galeria-0' + (n + 1))]

const db = new Database(path.join(ROOT, 'database/catalogo.db'))
const cats = new Set(db.prepare('select distinct categoria c from produtos where categoria is not null').all().map(r => r.c))
const faltam = [...new Set(j.produtos.map(p => p.importar.categoria))].filter(c => !cats.has(c))
console.log('categorias inexistentes (serão criadas ao inserir):', faltam)

const ausentes = j.produtos.flatMap(p => Object.values(p.imagens).map(x => path.join(p.pasta, x.arquivo))).filter(a => !fs.existsSync(path.join(SRC, a)))
if (ausentes.length) { console.log('ARQUIVOS AUSENTES:', ausentes); process.exit(1) }

const urlOf = arq => '/imagens/' + [PASTA, ...arq.split('/')].map(encodeURIComponent).join('/')
const rows = j.produtos.map(p => {
  const imgs = []
  for (const k of ORDEM.filter(k => p.imagens[k])) {
    const arq = `${p.pasta}/${p.imagens[k].arquivo}`
    const to = path.join(DEST, arq)
    fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(path.join(SRC, arq), to)
    imgs.push(urlOf(arq))
  }
  const i = p.importar
  return { imgs, row: { nome: i.nome, categoria: i.categoria, descricao: i.descricao, material: i.material,
    acabamento: i.acabamento, dimensoes: i.dimensoes || null, texto_livre: (i.texto_livre || []).join('\n'), pagina: p.paginas[0] } }
})

require('./_dimensoes-guard.cjs').assertDimensoes(rows.map(r => r.row).filter(r => r.dimensoes))
let cat = db.prepare('select id from catalogos where pasta=?').get(PASTA)
const res = []
db.transaction(() => {
  if (!cat) { cat = { id: db.prepare('insert into catalogos (nome,pasta,ano) values (?,?,?)').run(j.fornecedor, PASTA, 2026).lastInsertRowid }; console.log('catálogo criado id', cat.id) }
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
console.log(res.map(r => r.join(' | ')).join('\n'), '\nsem foto:', rows.filter(r => !r.imgs.length).length)
