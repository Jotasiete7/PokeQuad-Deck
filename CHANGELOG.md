# Changelog — PokeQuad Deck

Todas as mudanças relevantes deste projeto são documentadas neste arquivo.

## [1.0.0] — 2026-11-29

### Adicionado
- **Arquitetura Nativa Low-RAM (`BaseWindow` + `WebContentsView`)**: Composição direta das 4 instâncias isoladas (`persist:poke-slot-1..4`) num único passe de GPU, sem janelas *offscreen* duplicadas.
- **Interface Minimalista Dark Obsidian (`34px` Frameless)**:
  - Barra integrada sem borda legada do Windows, ícones vetoriais SVG monocromáticos e atualização incremental de DOM sem flicker.
  - Abas "ghost" com indicador de status em tempo real, RAM individual no tooltip e menu de contexto nativo.
- **Layouts Adaptativos (1 a 4 Contas) & Perfis**:
  - Grade adaptativa automática sem espaços vazios (`Solo`, `1×2` Lado a Lado/Empilhado, `Trio` e `2×2`).
  - Modo **Principal + Alts** (`60%`, `68%` ou `75%` no palco esquerdo + alts empilhadas à direita).
  - Modo **Colunas** (Ultrawide), **Foco** (`Alt+1..4`), **Tela Cheia Imersiva 0px** (`F11`) e **Popout para 2º Monitor** (movendo a própria view aberta com 0 MB extra).
  - Sistema de **Perfis** com 5 presets prontos e criação/exclusão de perfis personalizados.
- **Estabilidade para Farm Contínuo (24/7)**:
  - **Detector de Conexão/WebSocket Morta (`liveness.js`)**: Monitoramento leve via CDP (`Network`) que reconecta automaticamente abas cujo socket do jogo caiu silenciosamente.
  - **Prevenção de Suspensão do Windows** (configurável em `⚙`), **Wake-up Guard** pós-hibernação e **Anti-Crash-Loop**.
  - **Modo Eco Inteligente** (`12/4 FPS` visível, `1 FPS` na bandeja) + **GPU Clean** acima de 1,8 GB + **RAM Guard** opcional por teto de memória.
  - **Histórico de Eventos (`events.js`)**: Registro local dos últimos 150 eventos (alertas, quedas de rede, reciclagens e wake-up).
- **Vigia de Palavras (`watchers.js`) & Alertas**:
  - Leitura periódica em *Isolated World* a cada 8s (sem automação/macros) com destaque pulsante na aba, badge no ícone da bandeja, Notificação nativa do Windows e integração opcional via **Discord Webhook** criptografado.
- **Cofre Local de Credenciais (`vault.js` via Windows DPAPI)**:
  - Armazenamento criptografado com `safeStorage` nativo do Windows, captura em 1 clique dos campos digitados e autopreenchimento individual (`Ctrl+Shift+L`) ou em lote.
- **Ícone Oficial 3D & Atalho Desktop**:
  - Arte oficial multi-resolução (`16px` a `256px`) com cantos transparentes e script `Criar-Atalho-Desktop.ps1`.

### Segurança & Privacidade
- Bloqueio de *Site-per-Process* apenas para subframes com isolamento total mantido entre as 4 partições de conta (`-400 MB` de RAM).
- Filtro nativo bloqueando scripts de rastreamento/anúncios (`Google Tag Manager`, `Google Analytics`, `DoubleClick`, `Facebook Pixel`).
- Guarda estrita `will-navigate` restrita aos domínios do jogo/OAuth e bloqueio de permissões sensíveis (câmera, microfone, geolocalização, notificações web).
- Dados de sessão, cookies, histórico e cofre 100% contidos em `./dados/` e bloqueados no `.gitignore`.
