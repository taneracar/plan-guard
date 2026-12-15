import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'

const port = Number(process.env['PORT'] ?? 5214)
createServer(async (_req, res) => {
  res.setHeader('content-type', 'text/html; charset=utf-8')
  res.end(await readFile('report/index.html'))
}).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}`))
