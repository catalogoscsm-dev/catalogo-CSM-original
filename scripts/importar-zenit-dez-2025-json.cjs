// Importa Zenit Dez 2025 (118 produtos) de zenit-dez-2025.json, bloco "importar". Uso: node scripts/importar-quality-qualita.cjs [--dry-run]
// Cria o catálogo se não existir; chave idempotente = catalogo_id + codigo (fallback: nome). Não toca em produtos de outros fornecedores.
// Imagens: capa primeiro, depois galeria-NN (copiadas p/ imagens-src/imagens/<pasta>; o export-data.js gera os webp e o imagens-index.json).
// "duvidas" não vai ao site: vai para scripts/relatorios/zenit-dez-2025-duvidas.txt
const Database = require('better-sqlite3')
const fs = require('fs'), path = require('path')

const DRY = process.argv.includes('--dry-run')
const ROOT = path.join(__dirname, '..')
const PASTA = 'Zenit Dez 2025'
const SRC = `C:/Users/joao.miguel/Documents/PROJETOS CSM/catalogos/catalogos separados/${PASTA}/imagens dos produtos`
const j = JSON.parse(fs.readFileSync(path.join(SRC, '..', 'zenit-dez-2025.json'), 'utf8'))
if (j.produtos.length !== 118) { console.log('esperado 118 produtos, achei', j.produtos.length); process.exit(1) }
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
if (!DRY) fs.writeFileSync(path.join(__dirname, 'relatorios/zenit-dez-2025-duvidas.txt'),
  `Zenit Dez 2025 — dúvidas da auditoria (${linhas.length} de ${j.produtos.length} produtos). Unidade: ${j.unidade_medidas}\n\n` + linhas.join('\n\n') + '\n')

let cat = db.prepare('select id from catalogos where pasta=?').get(PASTA)
const res = []
const matched = new Set()
db.transaction(() => {
  if (!cat) { cat = { id: DRY ? -1 : db.prepare('insert into catalogos (nome,pasta,ano) values (?,?,?)').run(j.fornecedor, PASTA, 2025).lastInsertRowid }; console.log('catálogo criado id', cat.id) }
  const selCod = db.prepare('select id from produtos where catalogo_id=? and codigo=?')
  const selNome = db.prepare('select id from produtos where catalogo_id=? and nome=?')
  const ins = db.prepare(`insert into produtos (catalogo_id,codigo,nome,descricao,material,dimensoes,acabamento,pagina,texto_livre,imagens,categoria)
    values (@catalogo_id,@codigo,@nome,@descricao,@material,@dimensoes,@acabamento,@pagina,@texto_livre,@imagens,@categoria)`)
  const upd = db.prepare(`update produtos set codigo=@codigo,nome=@nome,descricao=@descricao,material=@material,dimensoes=@dimensoes,acabamento=@acabamento,
    pagina=@pagina,texto_livre=@texto_livre,imagens=@imagens,categoria=@categoria where id=@id`)
  // Lixo de importação antiga: linhas do catálogo com imagens vazias que NÃO estão no novo JSON.
  // Mesma chave do upsert (codigo, senão nome). Ocultas/favoritas também entram na lista, mas favoritas não são apagadas.
  const velhos = cat.id > 0 ? db.prepare("select id,codigo,nome,imagens from produtos where catalogo_id=? and (imagens is null or imagens in ('[]',''))").all(cat.id) : []
  const chaveNova = new Set(rows.map(r => r.row.codigo ? 'c:' + r.row.codigo : 'n:' + r.row.nome))
  const nomesNovos = new Set(rows.map(r => r.row.nome)), codsNovos = new Set(rows.map(r => r.row.codigo).filter(Boolean))
  const lixo = velhos.filter(v => !(v.codigo && codsNovos.has(v.codigo)) && !nomesNovos.has(v.nome))
  const fav = db.prepare('select count(*) n from favoritos where produto_id=?')
  const apagar = lixo.filter(v => !fav.get(v.id).n)
  console.log('LIXO a apagar (imagens vazias, fora do JSON):', apagar.length, 'de', velhos.length, 'sem imagem no catálogo; protegidos por favorito:', lixo.length - apagar.length)
  apagar.forEach(v => console.log('  - id', v.id, '|', v.codigo || '-', '|', v.nome))
  global.__apagar = apagar
  for (const r of rows) {
    const d = { ...r.row, catalogo_id: cat.id, imagens: JSON.stringify(r.imgs) }
    const ex = (d.codigo && selCod.get(cat.id, d.codigo)) || selNome.get(cat.id, d.nome)
    if (ex) matched.add(ex.id)
    if (DRY) { res.push([ex ? ex.id : '-', r.row.nome, ex ? 'atualizaria' : 'inseriria', r.imgs.length]); continue }
    if (ex) { upd.run({ ...d, id: ex.id }); res.push([ex.id, r.row.nome, 'atualizado', r.imgs.length]) }
    else { const id = ins.run(d).lastInsertRowid; matched.add(id); res.push([id, r.row.nome, 'inserido', r.imgs.length]) }
  }
  const del = db.prepare('delete from produtos where id=?')
  if (!DRY) for (const v of global.__apagar) del.run(v.id)
})()
db.close()
const cont = {}; res.forEach(r => cont[r[2]] = (cont[r[2]] || 0) + 1)
console.log(res.map(r => r.join(' | ')).join('\n'), '\n', cont, '\nsem foto:', rows.filter(r => !r.imgs.length).length, '| imagens:', rows.reduce((a, r) => a + r.imgs.length, 0))
