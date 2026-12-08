import { createInterface } from 'node:readline/promises';
import { stdin,stdout } from 'node:process';
import { readFileSync,writeFileSync,existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { Telegram } from '../src/telegram.js';
const rl=createInterface({input:stdin,output:stdout});
try {
  if(existsSync('.env')&&(await rl.question('.env уже существует. Заменить? Введите YES: '))!=='YES')process.exit(0);
  console.log('Создайте отдельного бота в @BotFather → /newbot. Токен вводится только здесь. Не публикуйте запись экрана.');
  const token=(await rl.question('Токен бота: ')).trim();
  if(!/^\d+:[\w-]+$/.test(token))throw Error('Неверный формат токена');
  const tg=new Telegram(token), bot=await tg.call('getMe');
  if((await tg.call('getWebhookInfo')).url)throw Error('У этого бота уже есть webhook. Создайте отдельного бота.');
  const code=randomBytes(12).toString('hex');
  console.log(`Откройте https://t.me/${bot.username} и отправьте ему:\n/pair ${code}\nОжидаю до 5 минут…`);
  const deadline=Date.now()+300000;let owner,offset=0;
  while(Date.now()<deadline&&!owner) {
    const updates=await tg.call('getUpdates',{offset,timeout:20,allowed_updates:['message']});
    for(const u of updates){offset=u.update_id+1;const m=u.message;if(m?.chat?.type==='private'&&m.text===`/pair ${code}`&&m.from.id===m.chat.id){owner=String(m.from.id);break;}}
  }
  if(!owner)throw Error('Время вышло. Повторите npm run setup.');
  const contents=readFileSync('.env.example','utf8').replace('TELEGRAM_BOT_TOKEN=','TELEGRAM_BOT_TOKEN='+token).replace('TELEGRAM_OWNER_ID=','TELEGRAM_OWNER_ID='+owner);
  writeFileSync('.env',contents,{mode:0o600});
  await tg.send(owner,'Привязка готова. На компьютере выполните npm start.');
  console.log('Готово: .env создан. Теперь npm test, затем npm start.');
}catch(e){console.error(e.message.startsWith('Telegram')?e.message:e.message.replace(/\d{5,}:[\w-]+/g,'[TOKEN]'));process.exitCode=1;}finally{rl.close();}
