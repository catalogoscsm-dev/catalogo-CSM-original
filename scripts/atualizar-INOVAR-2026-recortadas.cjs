// Troca as imagens da INOVAR 2026 pelas de "imagens recortadas" (PNG transparente). Mantém ids, textos e medidas.
// Galerias que não existem em "imagens recortadas" (pág 14, 15 e 30) são ignoradas de propósito. Uso: node scripts/atualizar-INOVAR-2026-recortadas.cjs
const Database = require('better-sqlite3')
const fs = require('fs'), path = require('path')
const ROOT = path.join(__dirname, '..')
const PASTA = 'INOVAR 2026'
const BASE = `C:/Users/joao.miguel/Documents/PROJETOS CSM/catalogos/catalogos separados/${PASTA}`
const SRC = path.join(BASE, 'imagens recortadas')
const j = JSON.parse(fs.readFileSync(path.join(BASE, 'inovar.json'), 'utf8'))
const DEST = path.join(ROOT, 'imagens-src', 'imagens', PASTA, 'recortadas')
const ORDEM = ['capa', ...Array.from({ length: 9 }, (_, n) => 'galeria-0' + (n + 1))]
const urlOf = arq => '/imagens/' + [PASTA, 'recortadas', ...arq.split('/')].map(encodeURIComponent).join('/')

const db = new Database(path.join(ROOT, 'database/catalogo.db'))
const cat = db.prepare('select id from catalogos where pasta=?').get(PASTA)
if (!cat) { console.log('INOVAR 2026 não está no banco'); process.exit(1) }
const upd = db.prepare('update produtos set imagens=? where id=?')
const sel = db.prepare('select id from produtos where catalogo_id=? and nome=?')
let nImgs = 0; const ignoradas = []; const log = []
db.transaction(() => {
  for (const p of j.produtos) {
    const imgs = []
    for (const k of ORDEM.filter(k => p.imagens[k])) {
      const arq = `${p.pasta}/${p.imagens[k].arquivo}`, from = path.join(SRC, arq)
      if (!fs.existsSync(from)) { ignoradas.push(`${p.importar.nome} (${arq})`); continue }
      const to = path.join(DEST, arq); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to)
      imgs.push(urlOf(arq))
    }
    const ex = sel.get(cat.id, p.importar.nome)
    if (!ex) throw new Error('produto não encontrado: ' + p.importar.nome)
    if (!imgs.length) throw new Error('sem capa recortada: ' + p.importar.nome)
    upd.run(JSON.stringify(imgs), ex.id); nImgs += imgs.length; log.push([ex.id, p.importar.nome, imgs.length].join(' | '))
  }
})()
db.close()
console.log(log.join('\n'), `\nprodutos: ${log.length} | imagens: ${nImgs} | galerias ignoradas:`, ignoradas)
