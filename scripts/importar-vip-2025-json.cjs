// Importa VIP 2025 (40 produtos) de vip-2025.json, bloco "importar". Uso: node scripts/importar-quality-qualita.cjs [--dry-run]
// Cria o catálogo se não existir; chave idempotente = catalogo_id + codigo (fallback: nome). Não toca em produtos de outros fornecedores.
// Imagens: capa primeiro, depois galeria-NN (copiadas p/ imagens-src/imagens/<pasta>; o export-data.js gera os webp e o imagens-index.json).
// "duvidas" não vai ao site: vai para scripts/relatorios/vip-2025-duvidas.txt
const Database = require('better-sqlite3')
const fs = require('fs'), path = require('path')

const DRY = process.argv.includes('--dry-run')
const ROOT = path.join(__dirname, '..')
const PASTA = 'VIP 2025'
const SRC = `C:/Users/joao.miguel/Documents/PROJETOS CSM/catalogos/catalogos separados/${PASTA}/imagens dos produtos`
const j = JSON.parse(fs.readFileSync(path.join(SRC, '..', 'vip-2025.json'), 'utf8'))
if (j.produtos.length !== 40) { console.log('esperado 40 produtos, achei', j.produtos.length); process.exit(1) }
const DEST = path.join(ROOT, 'imagens-src', 'imagens', PASTA)
const galeria = p => Object.keys(p.imagens).filter(k => /^galeria-\d+$/.test(k)).sort()
const ordem = p => ['capa', ...galeria(p)].filter(k => p.imagens[k])
// O banco usa categoria no singular para "Buffet" (18 existentes); demais nomes já batem com o banco.
const CAT = { Buffets: 'Buffet' }

const db = new Database(path.join(ROOT, 'database/catalogo.db'))
const cats = new Set(db.prepare('select distinct categoria c from produtos where categoria is not null').all().map(r => r.c))
const catOf = p => CAT[p.importar.categoria] || p.importar.categoria
console.log('categorias novas (serão criadas ao inserir):', [...new Set(j.produtos.map(catOf))].filter(c => !cats.has(c)))

const ausentes = j.produtos.flatMap(p => ordem(p).map(k => path.join(p.pasta, p.imagens[k].arquivo))).filter(a => !fs.existsSync(path.join(SRC, a)))
if (ausentes.length) { console.log('ARQUIVOS AUSENTES:', ausentes); process.exit(1) }
const semCapa = j.produtos.filter(p => !p.imagens.capa).map(p => p.nome)
if (semCapa.length) console.log('sem capa:', semCapa)

const urlOf = arq => '/imagens/' + [PASTA, ...arq.split('/')].map(encodeURIComponent).join('/')
const rows = j.produtos.map(p => {
  const imgs = []
  for (const k of ordem(p)) {
    const arq = `${p.pasta}/${p.imagens[k].arquivo}`
    if (!DRY) { const to = path.join(DEST, arq); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(path.join(SRC, arq), to) }
    imgs.push(urlOf(arq))
  }
  const i = p.importar
  return { imgs, row: { codigo: i.codigo || null, nome: i.nome, categoria: catOf(p), descricao: i.descricao, material: i.material,
    acabamento: i.acabamento, dimensoes: i.dimensoes || null, texto_livre: (i.texto_livre || []).join('\n'), pagina: p.paginas[0] } }
})

require('./_dimensoes-guard.cjs').assertDimensoes(rows.map(r => r.row).filter(r => r.dimensoes))

// relatório de dúvidas (consulta; não vai ao site)
const linhas = j.produtos.filter(p => p.duvidas && p.duvidas.length).map(p =>
  `[${p.importar.codigo}] ${p.importar.nome} (pág ${p.paginas[0]})\n` + p.duvidas.map(d => '  - ' + d).join('\n'))
fs.mkdirSync(path.join(__dirname, 'relatorios'), { recursive: true })
if (!DRY) fs.writeFileSync(path.join(__dirname, 'relatorios/vip-2025-duvidas.txt'),
  `VIP 2025 — dúvidas da auditoria (${linhas.length} de ${j.produtos.length} produtos). Unidade: ${j.unidade_medidas}\n\n` + linhas.join('\n\n') + '\n')

let cat = db.prepare('select id from catalogos where pasta=?').get(PASTA)
const res = []
const matched = new Set()
db.transaction(() => {
  if (!cat) { cat = { id: DRY ? -1 : db.prepare('insert into catalogos (nome,pasta,ano) values (?,?,?)').run(j.fornecedor, PASTA, 2025).lastInsertRowid }; console.log('catálogo criado id', cat.id) }
  const selCod = db.prepare('select id from produtos where catalogo_id=? and codigo=?')
  const selNome = db.prepare('select id from produtos where catalogo_id=? and lower(nome)=lower(?)')
  const ins = db.prepare(`insert into produtos (catalogo_id,codigo,nome,descricao,material,dimensoes,acabamento,pagina,texto_livre,imagens,categoria)
    values (@catalogo_id,@codigo,@nome,@descricao,@material,@dimensoes,@acabamento,@pagina,@texto_livre,@imagens,@categoria)`)
  const upd = db.prepare(`update produtos set codigo=@codigo,nome=@nome,descricao=@descricao,material=@material,dimensoes=@dimensoes,acabamento=@acabamento,
    pagina=@pagina,texto_livre=@texto_livre,imagens=@imagens,categoria=@categoria where id=@id`)
  for (const r of rows) {
    const d = { ...r.row, catalogo_id: cat.id, imagens: JSON.stringify(r.imgs) }
    // Códigos repetidos no JSON (ex.: VP-01 em 2 produtos) NÃO servem de chave: nesses casos vale só o nome.
    const codUnico = d.codigo && j.produtos.filter(p => p.importar.codigo === d.codigo).length === 1
    const ex = selNome.get(cat.id, d.nome) || (codUnico && selCod.get(cat.id, d.codigo)) || undefined
    if (ex && matched.has(ex.id)) throw new Error('colisão: ' + d.nome + ' casou com id já usado ' + ex.id)
    if (ex) matched.add(ex.id)
    if (DRY) { res.push([ex ? ex.id : '-', r.row.nome, ex ? 'atualizaria' : 'inseriria', r.imgs.length]); continue }
    if (ex) { upd.run({ ...d, id: ex.id }); res.push([ex.id, r.row.nome, 'atualizado', r.imgs.length]) }
    else { const id = ins.run(d).lastInsertRowid; matched.add(id); res.push([id, r.row.nome, 'inserido', r.imgs.length]) }
  }
})()
db.close()
const cont = {}; res.forEach(r => cont[r[2]] = (cont[r[2]] || 0) + 1)
console.log(res.map(r => r.join(' | ')).join('\n'), '\n', cont, '\nsem foto:', rows.filter(r => !r.imgs.length).length, '| imagens:', rows.reduce((a, r) => a + r.imgs.length, 0))
