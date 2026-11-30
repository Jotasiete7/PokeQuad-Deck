# PokeQuad Deck

Launcher desktop ultra-leve e minimalista (**Dark Obsidian**) desenvolvido do zero em Electron para rodar de **1 a 4 contas simultâneas de Poke Idle World (`https://pokeidle.io/app`)** com sessões isoladas, baixíssimo uso de RAM/GPU e recursos avançados de estabilidade para farm contínuo.

![PokeQuad Icon](assets/pokequad.png)

## Principais Recursos

- **Arquitetura Direta (`BaseWindow` + `WebContentsView`)**: Sem janelas *offscreen* duplicadas — composição nativa em passe único de GPU, bloqueio de trackers externos e desativação de *Site-per-Process* em subframes (~400 MB mais leve).
- **Grade Adaptativa (1 a 4 Contas) & Layouts**:
  - **Grade (`Alt+0`)**: Adapta-se automaticamente sem espaços vazios para `Solo (1)`, `Lado a Lado / Empilhado (2)`, `Trio (3)` ou `2×2 (4)`.
  - **Principal + Alts (`Alt+M` / `Alt+Shift+1..4`)**: Palco grande à esquerda (`60%`, `68%` ou `75%`) + demais contas empilhadas na coluna direita.
  - **Colunas**: Visão lado a lado ideal para monitores Ultrawide.
  - **Foco (`Alt+1..4`)** & **Tela Cheia Imersiva (`F11`)**: Oculta até os `34px` da barra superior.
  - **Popout para 2º Monitor**: Destaca qualquer conta em janela independente movendo a própria view aberta (0 MB extra de RAM).
- **Estabilidade para Farm 24/7**:
  - **Detector de WebSocket Morto (`liveness.js`)**: Monitora tráfego via CDP e reconecta automaticamente caso o socket do servidor caia silenciosamente.
  - **Wake-up Guard & Prevenção de Suspensão**: Mantém o farm ativo de madrugada e reconecta as abas ao voltar de hibernação.
  - **Modo Eco Inteligente + Bandeja (`1 FPS`)**: Reduz a taxa de quadros gráfica mantendo os loops JS 100% ativos em segundo plano.
  - **Histórico de Eventos**: Registra alertas, quedas e reconexões ocorridas durante a madrugada.
- **Vigia de Palavras (`Watchers`) & Alertas**:
  - Monitora palavras visíveis na tela (ex.: `Shiny`, `Boss`, `Desconectado`) sem automação/macros, disparando destaque na aba, alerta na bandeja, Notificação do Windows e **Webhook do Discord** opcional.
- **Cofre Local de Senhas (`Windows DPAPI`)**:
  - Salva e criptografa logins localmente via `safeStorage` do Windows, permitindo preenchimento rápido com **`Ctrl + Shift + L`** ou em todas as contas de uma vez pelo ícone de Chave.
- **100% Portátil**: Sessões, cookies, configurações e cofre ficam restritos à pasta local `./dados/` (ignorada pelo `.gitignore`).

## Como Executar

```bash
npm install
npm start
```

No Windows, execute `Criar-Atalho-Desktop.ps1` uma vez para gerar o atalho **PokeQuad Deck** na Área de Trabalho (ou abra via `iniciar.bat`).

## Atalhos Rápidos

| Atalho | Ação |
| :--- | :--- |
| `Alt + 0` | Grade Adaptativa (1 a 4 contas) |
| `Alt + 1..4` | Focar conta em tela cheia |
| `Alt + M` / `Alt + Shift + 1..4` | Layout Principal + Alts na lateral |
| `Alt + S` | Abrir / fechar a **Central Quad** (Sessão e Estoque das 4 contas) |
| `F11` | Modo Imersivo (100% tela cheia sem barra) |
| `Ctrl + Shift + L` | Preencher login salvo da conta ativa |
| `Ctrl + Alt + B` | **Boss Key** global (esconde tudo na bandeja e silencia áudio) |

## Estrutura do Projeto

```text
PokeQuad-Deck/
├── assets/                  # Ícones multi-resolução (.ico / .png)
├── src/
│   ├── main/
│   │   ├── main.js          # Orquestrador Electron, geometria adaptativa, Popout e IPC
│   │   ├── hud.js           # Coletor passivo da HUD, autonomia de estoque e diário de Shinies
│   │   ├── config.js        # Persistência sanitizada de configurações e perfis
│   │   ├── liveness.js      # Detector de WebSocket morto via CDP Network
│   │   ├── watchers.js      # Vigia de palavras em Isolated World + Discord Webhook
│   │   ├── vault.js         # Cofre de credenciais criptografado via Windows DPAPI
│   │   ├── events.js        # Log rotativo de eventos de madrugada
│   │   ├── backup.js        # Exportador .zip nativo de sessões ignorando pastas de cache
│   │   └── icon.js          # Gerador de badge dinâmico de alerta na bandeja
│   ├── preload/
│   │   ├── topbar.js        # Ponte IPC isolada da barra superior
│   │   └── central.js       # Ponte IPC isolada da Central Quad
│   └── renderer/
│       ├── topbar.html      # Barra superior minimalista Dark Obsidian (34px)
│       ├── topbar.css       # Estilização sem bordas e micro-badges ao vivo
│       ├── topbar.js        # Renderização incremental do DOM sem flicker
│       ├── central.html     # Dashboard Central Quad (Sessão 4x + Totais + Diário)
│       ├── central.css      # Visual Dark Obsidian da Central Quad
│       └── central.js       # Renderização dos cards comparativos e controles de alerta
├── Criar-Atalho-Desktop.ps1 # Gerador de atalho nativo do Windows (.lnk)
├── iniciar.bat              # Inicializador rápido sem janela de terminal
└── CHANGELOG.md             # Histórico detalhado de versões
```

## Segurança & Privacidade

- **Zero Telemetria**: Nenhuma informação é enviada para servidores externos; as abas comunicam-se diretamente com `pokeidle.io` (e opcionalmente com o seu próprio Webhook do Discord, caso configurado).
- **Sessões Blindadas**: Permissões de câmera, microfone e geolocalização são bloqueadas na raiz de cada sessão, e cliques em links externos abrem fora do aplicativo.
- **Dados Locais Ignorados no Git**: Toda a pasta `dados/` (`Cookies`, `Local Storage`, `config.json`, `events.json` e `vault.json`) está protegida pelo `.gitignore`.

