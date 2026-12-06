# Roll & Draw

Jogo dos pontinhos (*dots and boxes*) com dados, cartas mágicas e 10 temas. Roda no navegador, no celular, no tablet e na TV. Dá para jogar no mesmo aparelho (contra amigos ou contra o PC) ou online, em salas com link.

![Telas do jogo](docs/img/telas.png)

## Como jogar

- Antes da partida, cada jogador joga dois dados. Quem somar mais começa e a vez segue da maior soma para a menor. Quem empatar joga de novo, só entre os empatados.
- Na sua vez, ligue dois pontinhos vizinhos com um traço.
- Quem fecha o quarto lado de um quadradinho marca o quadrado e joga de novo.
- Ganha quem fechar mais quadrados quando o tabuleiro acabar.

### Regra com dado (Roll)

- No começo da vez, toque no dado de 1 a 6 vezes (o número de rolagens se escolhe em Opções; o padrão é 4).
- A soma dos dados é o número de traços da vez. O número grande vai descendo a cada traço até chegar a 0.
- O dado gira enquanto você toca nele ou segura o dedo. O número só vale 1,3 segundo depois do último toque.
- Fechou um quadrado e ainda tem traços? Os quadrados ligados a ele que só precisam de um traço se fecham sozinhos, um traço cada, enquanto sobrarem traços.

### Moedas e cartas (Draw)

As cartas só existem na regra com dado.

- Cada jogador começa com 3 moedas e ganha +1 moeda por quadrado fechado.
- Sortear uma carta custa 3 moedas. O máximo é 3 cartas por jogador em cada partida.
- O botão de cartas no topo abre a sua mão: as cartas aparecem em linha. Toque numa carta para usá-la, ou toque fora para fechar.
- No online, ninguém vê as moedas nem as cartas dos outros. O servidor só envia esses dados para o dono.

| Carta | Efeito |
|---|---|
| Sorte | O próximo dado sai 5 ou 6 |
| Dado extra | +1 dado nesta vez |
| Segunda chance | Gire os dados de novo |
| Mais um | +1 traço |
| Mais dois | +2 traços |
| Mais três | +3 traços |

![Cartas](docs/img/cartas.png)

### Sala online

- Quem entra na sala informa o nome e a cor do traço (a tela já vem com os últimos usados). Cor já escolhida por outro jogador fica bloqueada.
- Só o anfitrião muda as opções da partida (tabuleiro, regra, rolagens), e só antes de começar. Depois de começar elas ficam travadas. Tema e sons são de cada um.
- O anfitrião começa a partida com o botão ▶ (precisa de pelo menos 2 jogadores, até 6). Quem entra depois disso fica assistindo.
- No fim da partida dá para sair ou recomeçar. Ao recomeçar, quem venceu começa e a vez segue a classificação da partida anterior (quem estiver offline fica de fora). No online, só o anfitrião recomeça.
- Se o anfitrião sair, a sala passa para o próximo jogador, por ordem de chegada. Se todos saírem, a sala fecha (depois de 1 minuto, para um recarregar de página não perder o jogo).
- Desfazer volta só o último traço do próprio jogador, uma vez por rodada.

### Opções

- 2 a 6 jogadores. Cada jogador pode ser Pessoa ou PC (o PC tem os níveis fácil e esperto).
- Tamanho do tabuleiro de 3 a 36. O máximo é 12 no celular e 24 no tablet.
- Regra normal ou com dado, e número de rolagens.
- 10 temas: Caderno, Neon, Lousa, Espaço, Tesouro, Floresta, Doces, Mar, Fliperama e Mágico.
- Som do dado (Feltro, Mesa de madeira, Bandeja), efeitos sonoros e música.

O PDF [docs/cartas-e-tabuleiros.pdf](docs/cartas-e-tabuleiros.pdf) mostra todos os temas, com o tabuleiro e as 6 cartas de cada um.

## Estrutura

```
public/index.html              landing page (rollanddraw.com.br/)
public/jogar/index.html        o jogo inteiro (HTML + CSS + JS, sem build; cartas e sons embutidos)
public/privacidade/            política de privacidade (exigida pelo Facebook)
public/exclusao-de-dados/      como apagar a conta (exigida pelo Facebook)
public/img/                    prints dos temas e cartas usados na landing page
src/worker.js                  Cloudflare Worker + Durable Object "Room" (uma sala online por objeto, via WebSocket)
src/auth.js                    login com Facebook, sessões e perfis (D1)
migrations/                    esquema do banco D1 (o Worker também cria as tabelas sozinho)
wrangler.jsonc                 configuração do Cloudflare
assets/cartas/                 arte das cartas por tema (webp 200x360)
assets/sons/                   sons de dado (MIT, veja NOTICE.md)
docs/                          PDF com cartas e tabuleiros, imagens e proposta da tela inicial
```

O jogo é um arquivo só. Abrindo `public/jogar/index.html` direto no navegador (`file://`), ele funciona no modo local. O modo online e o login ligam sozinhos quando a página é servida por http(s), pelo Worker. Links antigos de sala (`/?sala=CODIGO`) são levados para `/jogar/?sala=CODIGO`.

## Rodar e publicar no Cloudflare (plano gratuito)

Você precisa do Node.js 18 ou mais novo e de uma conta gratuita no Cloudflare.

```bash
npm install
npx wrangler login     # só na primeira vez, abre o navegador
npm run dev            # testa em http://localhost:8787
npm run deploy         # publica em https://roll-and-draw.<sua-conta>.workers.dev
```

- O Worker se chama `roll-and-draw` (campo `"name"` em `wrangler.jsonc`).
- Também dá para publicar sem a linha de comando. No painel do Cloudflare, vá em Workers & Pages, depois Create, depois Import a repository, e escolha este repositório. Use `npx wrangler deploy` como comando de deploy. A cada push na `main` o jogo é publicado de novo.
- As salas usam Durable Objects com SQLite, que estão incluídos no plano gratuito.
- Uma sala fica guardada por 1 dia depois que todos saem.

### Domínio próprio (rollanddraw.com.br)

1. Adicione o domínio ao Cloudflare (Websites, depois Add a domain) e troque os nameservers no registro.br pelos que o Cloudflare indicar. A propagação pode levar algumas horas.
2. No painel, abra o Worker `roll-and-draw`, vá em Settings e depois em Domains & Routes, e adicione os Custom domains `rollanddraw.com.br` e `www.rollanddraw.com.br`. O Cloudflare cria o DNS e o certificado HTTPS sozinho.
3. Opcional: para fixar isso no código, acrescente em `wrangler.jsonc`:

   ```jsonc
   "routes": [
     { "pattern": "rollanddraw.com.br", "custom_domain": true },
     { "pattern": "www.rollanddraw.com.br", "custom_domain": true }
   ]
   ```

   Só faça isso depois que o domínio estiver ativo no Cloudflare. Antes disso, o deploy falha.

O online funciona em qualquer um desses endereços, porque a página abre a sala no mesmo host (`wss://<host>/ws/<código>`).

## Login com Facebook

O login é opcional: o jogo funciona igual sem conta. Quem entra aparece com o nome e a foto do Facebook. O Worker guarda só o ID do app, o nome e a foto, no banco D1 `roll-and-draw`.

Rotas do Worker:

| Rota | O que faz |
|---|---|
| `GET /auth/facebook?volta=/jogar/` | manda para o Facebook |
| `GET /auth/facebook/callback` | volta do Facebook, cria a sessão (cookie `rd_session`, 60 dias) |
| `POST /auth/logout` | sai |
| `GET /api/me` | `{ login, user }`, onde `login` diz se o Facebook está configurado |
| `DELETE /api/me` | apaga a conta |
| `GET /api/avatar/<id>` | foto do jogador |
| `POST /auth/facebook/delete` | callback de exclusão de dados do Facebook (`signed_request`) |
| `GET /auth/facebook?amigos=1` | pede também `user_friends` (`auth_type=rerequest`) e atualiza os amigos |
| `GET /api/friends` | amigos que também jogam: `{ granted, syncedAt, friends: [{ id, name, firstName, avatar }] }` |
| `GET /api/challenges` | desafios recebidos (pendentes) e enviados (últimos 10 min) |
| `POST /api/challenges` | `{ to: <id> }` cria um desafio e devolve `{ id, code }`; só entre amigos |
| `POST /api/challenges/<id>/accept` | aceita e devolve o código da sala |
| `POST /api/challenges/<id>/decline` | recusa |
| `POST /api/challenges/<id>/cancel` | cancela (só quem desafiou, enquanto pendente); o jogo chama ao sair da sala |

### Configurar o app no Facebook (uma vez)

1. Em [developers.facebook.com](https://developers.facebook.com/apps), crie um app do tipo "Autenticar e solicitar dados de usuários com o Login do Facebook" (Consumer).
2. Em Configurações do app, depois Básico: preencha a URL da política de privacidade `https://rollanddraw.com.br/privacidade/`, a URL de exclusão de dados `https://rollanddraw.com.br/auth/facebook/delete` (tipo "URL de retorno de chamada"), o ícone e a categoria Jogos. Em Domínios do app, coloque `rollanddraw.com.br`.
3. Em Login do Facebook, depois Configurações, adicione as URIs de redirecionamento OAuth válidas:
   `https://rollanddraw.com.br/auth/facebook/callback` e `https://roll-and-draw.<sua-conta>.workers.dev/auth/facebook/callback`.
4. Copie o ID do app e a chave secreta e grave como segredos do Worker (nunca no repositório):

   ```bash
   npx wrangler secret put FB_APP_ID
   npx wrangler secret put FB_APP_SECRET
   ```

   Ou pelo painel: Worker `roll-and-draw`, Settings, Variables and Secrets, tipo Secret.
5. Publique o app (modo Ao vivo) para que outras pessoas consigam entrar. Enquanto estiver em desenvolvimento, só quem tem papel no app (administrador, testador) consegue logar.

Para testar local, crie `.dev.vars` (já está no `.gitignore`) com `FB_APP_ID=...` e `FB_APP_SECRET=...` e adicione `http://localhost:8787/auth/facebook/callback` nas URIs de redirecionamento.

### Convidar e desafiar amigos

- **Convidar (sem login):** o ícone de avião de papel na sala abre o compartilhamento do celular (`navigator.share`). No computador, abre o Send Dialog do Messenger com o link da sala (`app_id` vem de `/api/me`; o `redirect_uri` é `/fechar/`, que fecha o popup). Se nada disso der, o link é copiado.
- **Desafiar (com login):** na tela inicial, o ícone de amigos abre a lista. A primeira vez pede a permissão `user_friends` ao Facebook. O Worker lê `/me/friends` (paginando), cruza com os jogadores cadastrados e guarda os vínculos nos dois sentidos em `friendships`; o token não é guardado. O botão de atualizar refaz esse login.
- O Facebook só devolve amigos que também usam o app e também deram `user_friends`. Em modo de desenvolvimento, só quem tem papel no app (administrador, testador). Para publicar para todo mundo, `user_friends` precisa passar pelo App Review da Meta.
- Quem desafia cria a sala e espera; o amigo recebe um aviso (consulta a cada 15 s com a aba visível) e entra na sala ao aceitar. Desafios expiram em 10 minutos.
- Segurança: o servidor só aceita desafio entre amigos, exige `Origin` do próprio site em todo POST, limita 5 desafios por minuto e 3 pendentes por pessoa, e nunca envia o ID do Facebook ao navegador. Excluir a conta apaga amizades (dos dois lados) e desafios.
- Tabelas: `migrations/0002_friends_challenges.sql` (o Worker também cria sozinho).
- Se a Graph API falhar (permissões ou qualquer página de `/me/friends`), nada é alterado e o jogo mostra um aviso; os vínculos só são apagados quando o Facebook diz que `user_friends` foi recusado.
- O aviso de desafio (polling) só roda para quem autorizou a lista de amigos. O limite de leituras é contado em memória, sem escrever no D1.
- Um Cron Trigger de hora em hora (`triggers` no `wrangler.jsonc`) apaga desafios vencidos, contadores antigos e sessões expiradas.

### www

Só `rollanddraw.com.br` (sem www) está cadastrado na Meta, e o `redirect_uri` usa o domínio da página. O Worker redireciona `www` nas rotas `/auth/*` e `/api/*`, e a landing e o jogo redirecionam por JavaScript. Para cobrir tudo no servidor, crie uma Redirect Rule no Cloudflare: Rules, Redirect Rules, "Redirect from WWW to root" (modelo pronto), com status 301 e "Preserve query string".

### Como funciona o online

- Um jogador cria a sala e manda o link (ou o código de 6 letras).
- O anfitrião escolhe tamanho, regra, tema e número de jogadores.
- A partida começa quando todos entram.
- Cada cliente calcula as jogadas e envia o estado para a sala.
- O Worker guarda o último estado e repassa aos outros jogadores. Antes de repassar, remove moedas e cartas que não são de quem recebe.

## Licença

O código e a arte das cartas estão sob a licença GNU GPL v3.0. O texto completo está em [LICENSE](LICENSE). Os sons de dado são de terceiros, sob licença MIT. Veja [NOTICE.md](NOTICE.md).
