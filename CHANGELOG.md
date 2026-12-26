# Changelog — PokeQuad Deck

Todas as mudanças relevantes deste projeto são documentadas neste arquivo.

## [1.3.0] — 2026-12-26

### Adicionado & Atualizado (Compatibilidade PokeIdle `v1.575+`)
- **Suporte Nativo ao Modo Economia ("Desligar a Cena" → `#eco-placar`)**:
  - A **Central Quad** agora lê automaticamente todos os KPIs, tempo, Shinies, gastos e drops direto do `#eco-placar` / `#eco-achados` nativo do jogo — permitindo desligar a cena gráfica nas 4 contas para poupar CPU/GPU sem precisar manter a janelinha `SESSÃO` aberta.
- **Seletores Oficiais por ID & Estoque com Painel Recolhido**:
  - Leitura direta via `#tr-nick`, `#tr-level`, `#tr-gold` (capturando o valor inteiro real sem corte visual de reticências), `#auto-ball-opts`, `#auto-potion-opts`, `#auto-revive-opts` e `[data-k]` — funcionando em qualquer idioma (`PT/EN/ES`) e mesmo com o painel `Automações` recolhido (`#btn-auto-toggle`).
- **Alerta de Limite de Pokémon (`Coleção / Depot Cheio`)**:
  - Monitora passivamente os medidores de lotação (`#depot-guardados-teto` e `#depot-colecao-teto`) introduzidos na atualização de dezembro do PokeIdle, disparando aviso antes de travar capturas.
- **12 Drops Raros Oficiais + `Diamantes` / `Gemas` + Faixa de Eventos**:
  - Suporte completo aos novos drops da Torre Eterna/Bosses (*Frag. Mega*, *Frag. Mega Shiny*, *Peça TM*, *Peça TM AoE*, *Frag. Ovo Shiny*, *Mystic/Safari Ticket*, *Osso*, etc.), somatório de Diamantes e Gemas na Central e exibição do evento global ativo (`#evento-faixa`).
- **Navegação & Login Social (`2FA`)**: Rotas adicionais liberadas para fluxos de confirmação OAuth/2FA do Google.

## [1.2.3] — 2026-12-08

### Melhorado
- **Botão de Limpeza Profunda de RAM (`#btn-ram` na barra superior)**:
  - Ao clicar no medidor de RAM no topo, agora limpa o cache de disco, recarrega automaticamente qualquer aba acima de `320 MB` (sem afetar telas de login) e recicla o processo de GPU se estiver acima de `600 MB`, exibindo o antes/depois em MB.
- **RAM Guard ativado por padrão (`450 MB`)**:
  - Contas ociosas que passarem de `450 MB` passam a ser recicladas automaticamente sem precisar fechar e reabrir o PokeQuad Deck (ainda configurável em `⚙` entre `Desligado`, `350 MB` e `450 MB`).

## [1.2.2] — 2026-12-04

### Adicionado & Otimizado
- **Versão Portátil 32-bit (`PokeQuad-Deck-32bits-Portable.exe` — Windows x86 / `ia32`)**:
  - Novo script `npm run build:exe32` (e `npm run build:all`) gerando executável standalone compatível com instalações legadas do Windows 10/8.1 de 32 bits em notebooks antigos dedicados a farm 24/7, sem alterar o build principal de 64 bits (`PokeQuad-Deck-Portable.exe`).
- **Auto-Tuning Inteligente para PCs Low-RAM (`≤ 4 GB` ou `32-bit`)**:
  - Detecção automática via `os.totalmem()` e `process.arch`: em máquinas de até 4 GB de RAM ou arquitetura `ia32`, reduz preventivamente o heap V8 por slot (`192 MB`), os caches de disco/shaders (`12 MB` / `1 MB`) e o gatilho do `GPU Clean` (`750 MB` com janela de `45 min`), evitando atingir o limite de endereçamento de 2 GB do Windows 32-bit com 4 contas abertas.
  - Em computadores modernos (`> 4 GB` / `64-bit`), preserva integralmente os tetos originais (`256 MB` V8 / `1800 MB` GPU Clean).

## [1.2.1] — 2026-12-02

### Adicionado
- **Executável Único Portátil (`PokeQuad-Deck-Portable.exe` — ~80 MB)**:
  - Empacotamento standalone via `electron-builder` com ícone oficial e integridade ASAR embutidos — roda direto com duplo clique em qualquer Windows 64-bit sem precisar instalar Node.js.
  - Suporte automático a `PORTABLE_EXECUTABLE_DIR`: cria e mantém a pasta `./dados/` exatamente ao lado de onde o `.exe` estiver salvo.
- **Auto-verificação no `iniciar.bat`**: Detecta caso alguém baixe apenas o código-fonte sem `node_modules`, instalando via `npm` automaticamente se disponível ou orientando o download do `.exe` pronto na aba Releases.

## [1.2.0] — 2026-11-30

### Adicionado (Central Quad — 100% Leitura Passiva / Zero Macro)
- **Painel `Central Quad` (`Alt + S` ou botão `Central` na barra)**:
  - Visão unificada **Dark Obsidian** criada sob demanda (0 MB de RAM quando fechada) consolidando o somatório das 4 contas (Lucro Líquido/h, XP/h, Gold total nas carteiras, Abates/h, Placar Global de Shinies e Drops Raros) + 4 cartões comparativos lado a lado.
  - Botão **Copiar resumo** que gera relatório formatado das 4 contas pronto para colar no Discord.
- **Radar de Estoque & Cálculo de Autonomia (`hud.js`)**:
  - Lê passivamente o estoque em uso no painel `Automações` (Pokébolas, Poções e Revives) e calcula em **quantas horas/minutos** cada item vai acabar com base no ritmo real de consumo.
  - Alerta configurável por quantidade mínima ou horas restantes (destaque na aba + Windows Toast + Discord Webhook).
- **Diário Automático de Shinies (`dados/shiny-diary.json`)**:
  - Detecta o exato instante em que os contadores de `Shiny vistos` ou `capturados` sobem na janela `Sessão`, registrando data/hora, conta e mapa com alerta imediato.
- **Detector de Hunt Parada**:
  - Avisa caso o XP do treinador de uma conta aberta fique estagnado pelo tempo configurado (ex.: Pokémon desmaiado sem poção/revive).
- **Micro-Badges ao vivo nas abas (`34px`)**:
  - Exibe estoque resumido de bolas e placar de Shiny diretamente nas abas superiores, além de ferramenta de calibração (`⚙ → Central Quad → Gerar diagnóstico da HUD`).

## [1.1.0] — 2026-11-30

### Adicionado & Melhorado
- **Proteção Anti-Queda do Driver de Vídeo (`GpuGuard`)**:
  - Flag `disable-gpu-process-crash-limit` impede que o Electron feche sozinho durante a madrugada caso o driver da placa de vídeo reinicie (ex.: monitor desligando em DisplayPort/HDMI ou TDR do Windows).
  - Caso a GPU entre em loop severo de falhas (4 quedas em 2 minutos), o aplicativo reabre automaticamente em modo de renderização via software (`--no-gpu`) preservando o farm.
- **Critério Inteligente de Crescimento no `GPU Clean` (`1.5x`)**:
  - Só recicla o processo de vídeo se ele ultrapassar `1,8 GB` **e** tiver crescido pelo menos 50% acima do patamar estável medido após o aquecimento.
- **Buffer Zero no Detector de WebSocket (`liveness.js`)**:
  - `Network.enable` ajustado para `maxTotalBufferSize: 0` e `maxResourceBufferSize: 0`, monitorando quedas de socket com retenção literal de 0 bytes de pacotes na RAM.
- **Exportador Nativo de Backup Leve (`.zip` sem caches em `backup.js`)**:
  - Nova opção em `⚙ → Exportar Backup Leve (.zip sem caches)...` que sincroniza os cookies na hora e gera um `.zip` compacto das 4 sessões, perfis e cofre ignorando automaticamente pastas pesadas de cache (`Cache`, `Code Cache`, `GPUCache`, `ShaderCache`, etc.).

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
