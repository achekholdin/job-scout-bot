import { existsSync } from 'node:fs';
console.log('Node:',process.version);
console.log('Node 24:',process.versions.node.split('.')[0]==='24'?'OK':'Установите Node.js 24 LTS');
console.log('.env:',existsSync('.env')?'есть':'нет; npm run setup');
console.log('Этот check не подключается к Telegram/почте. Полная диагностика источников: /status в Telegram.');
