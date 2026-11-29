# PokeQuad Deck

Launcher ultra-leve 100% autoral feito sob medida para rodar até **4 contas simultâneas de Poke Idle World (`https://pokeidle.io/app`)** com sessões isoladas e consumo mínimo de RAM/GPU.

## Diferenciais de Performance & Privacidade

- **Arquitetura Direta (`BaseWindow` + 4 `WebContentsView`)**: Sem janelas `offscreen` duplicadas nem cópia extra de texturas — o próprio compositor do Chromium renderiza os 4 quadrantes num único passe.
- **Teto de Memória V8 (`--max-old-space-size=192`)**: Evita que abas abertas por muitas horas inflem o consumo de RAM, além de desligar o `SpareRenderer` e o `BackForwardCache` do Chromium.
- **Modo Eco Inteligente**: Mantém os loops JavaScript das 4 contas rodando 100% sem atraso em segundo plano (`backgroundThrottling: false`), mas reduz a renderização gráfica para `12/4 FPS` (e `1 FPS` quando oculto na bandeja do Windows).
- **Pausa Real por Conta (`⏻`)**: Se quiser jogar só com 2 ou 3 contas num momento, desligar o slot encerra o processo daquela aba e devolve 100% da RAM dela ao sistema.
- **100% Portátil em `D:\`**: Todos os logins, cookies (`persist:poke-slot-1..4`), cache e `config.json` ficam isolados dentro da pasta `./dados/` (ignorada no `.gitignore`), sem sujar o drive `C:`.

## Como Usar

- **Duplo clique** em `iniciar.bat` (abre direto sem deixar janela preta de terminal aberta); ou
- Via terminal na pasta do projeto: `npm.cmd start`

## Atalhos Rápidos

- `Alt + 0`: Grade **2×2** (4 contas visíveis lado a lado)
- `Alt + 1` a `Alt + 4`: Foca a respectiva conta em **tela cheia** (as outras 3 continuam farmando normalmente em segundo plano)
- **Duplo clique no nome da conta**: Renomeia a conta (ex.: `Main`, `Alt 1`, `Alt 2`, `Alt 3`)
