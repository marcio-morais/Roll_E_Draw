# Roll & Draw

Jogo dos pontinhos (*dots and boxes*) com dados, cartas mágicas e 10 temas. Roda no navegador, no celular, no tablet e na TV. Dá para jogar no mesmo aparelho (contra amigos ou contra o PC) ou online, em salas com link.

![Telas do jogo](docs/img/telas.png)

## Como jogar

- Na sua vez, ligue dois pontinhos vizinhos com um traço.
- Quem fecha o quarto lado de um quadradinho marca o quadrado e joga de novo.
- Ganha quem fechar mais quadrados quando o tabuleiro acabar.

### Regra com dado (Roll)

- No começo da vez, toque no dado de 1 a 6 vezes (o número de rolagens se escolhe em Opções; o padrão é 4).
- A soma dos dados é o número de traços da vez. O número grande vai descendo a cada traço até chegar a 0.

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

### Opções

- 2 a 6 jogadores. Cada jogador pode ser Pessoa ou PC (o PC tem os níveis fácil e esperto).
- Tamanho do tabuleiro de 3 a 36. O máximo é 12 no celular e 24 no tablet.
- Regra normal ou com dado, e número de rolagens.
- 10 temas: Caderno, Neon, Lousa, Espaço, Tesouro, Floresta, Doces, Mar, Fliperama e Mágico.
- Som do dado (Feltro, Mesa de madeira, Bandeja), efeitos sonoros e música.

O PDF [docs/cartas-e-tabuleiros.pdf](docs/cartas-e-tabuleiros.pdf) mostra todos os temas, com o tabuleiro e as 6 cartas de cada um.

## Estrutura

```
public/index.html   o jogo inteiro (HTML + CSS + JS, sem build; cartas e sons embutidos)
src/worker.js       Cloudflare Worker + Durable Object "Room" (uma sala online por objeto, via WebSocket)
wrangler.jsonc      configuração do Cloudflare
assets/cartas/      arte das cartas por tema (webp 200x360)
assets/sons/        sons de dado (MIT, veja NOTICE.md)
docs/               PDF com cartas e tabuleiros, imagens e proposta da tela inicial
```

O jogo é um arquivo só. Abrindo `public/index.html` direto no navegador (`file://`), ele funciona no modo local. O modo online liga sozinho quando a página é servida por http(s), pelo Worker.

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

### Como funciona o online

- Um jogador cria a sala e manda o link (ou o código de 6 letras).
- O anfitrião escolhe tamanho, regra, tema e número de jogadores.
- A partida começa quando todos entram.
- Cada cliente calcula as jogadas e envia o estado para a sala.
- O Worker guarda o último estado e repassa aos outros jogadores. Antes de repassar, remove moedas e cartas que não são de quem recebe.

## Licença

O código e a arte das cartas estão sob a licença GNU GPL v3.0. O texto completo está em [LICENSE](LICENSE). Os sons de dado são de terceiros, sob licença MIT. Veja [NOTICE.md](NOTICE.md).
