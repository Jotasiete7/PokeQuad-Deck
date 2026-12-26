# PokeQuad Deck

Launcher desktop ultra-leve e minimalista (**Dark Obsidian**) desenvolvido do zero em Electron para rodar de **1 a 4 contas simultâneas de Poke Idle World (`https://pokeidle.io/app`)** com sessões isoladas, baixíssimo uso de RAM/GPU, telemetria passiva unificada (**Central Quad**) e blindagem para farm contínuo 24/7.

![PokeQuad Icon](assets/pokequad.png)

> **Versão atual:** `v1.3.0` — Compatível com PokeIdle `v1.575+` (incluindo leitura direta do modo *Desligar a Cena / `#eco-placar`*, 12 Drops Raros, Gemas e alerta de Teto do Depot). 100% leitura passiva (*Zero Macro*).

---

## Principais Recursos

### 1. Central Quad (`Alt + S` — Painel Multi-Contas & Radar de Autonomia)
- **Painel Sob Demanda (0 MB quando fechado)**: Consolida o somatório em tempo real das 4 contas (*Lucro Líquido/h*, *XP/h*, *Gold total nas carteiras*, *Abates/h*, *Placar Global de Shinies* e *Drops Raros* como *Boss Tokens* e *Ossos*) ao lado de 4 cartões comparativos individuais.
- **Radar de Estoque & Autonomia em Horas**: Lê passivamente o estoque em uso no painel `Automações` do jogo e calcula em **quantas horas/minutos** suas Pokébolas e Poções vão acabar, disparando alerta quando atingir o mínimo configurado.
- **Diário Automático de Shinies**: Registra data, hora, conta e mapa (`dados/shiny-diary.json`) no exato instante em que o contador de *Shiny vistos* ou *capturados* aumenta, enviando alerta no Windows e Discord.
- **Detector de Hunt Parada**: Avisa caso o XP do treinador de uma conta aberta pare de subir pelo tempo configurado (ex.: Pokémon desmaiado sem poção/revive).
- **Micro-Badges na Barra (`34px`) & Relatório Discord**: Exibe estoque e placar de Shiny diretamente nas abas superiores e gera resumo formatado em 1 clique (**Copiar resumo**).
- *Dica de uso*: Basta deixar a janelinha **`SESSÃO`** aberta **OU** usar o botão nativo **"Desligar a cena" (Modo Economia)** do próprio jogo nas contas para que o leitor passivo enxergue XP/h, Lucro/h, Shinies e os 12 Drops Raros continuamente (o estoque de bolas/poções é lido mesmo com o painel *Automações* recolhido).

### 2. Arquitetura Ultra-Leve & Layouts Adaptativos (1 a 4 Contas)
- **Composição Direta (`BaseWindow` + `WebContentsView`)**: Passe único de GPU sem janelas *offscreen* duplicadas, bloqueio nativo de trackers externos e desativação de *Site-per-Process* apenas em subframes (~400 MB mais leve, mantendo as 4 contas 100% isoladas em `persist:poke-slot-1..4`).
- **Grade Adaptativa (`Alt + 0`)**: Reorganiza a tela sem espaços vazios para `Solo (1)`, `1×2 Lado a Lado / Empilhado (2)`, `Trio (3)` ou `2×2 (4)` — fechar uma conta encerra seu processo e devolve ~180 MB de RAM na hora.
- **Principal + Alts (`Alt + M` / `Alt + Shift + 1..4`)**: Palco grande à esquerda (`60%`, `68%` ou `75%`) + demais contas empilhadas na lateral direita.
- **Colunas (Ultrawide)**, **Foco (`Alt + 1..4`)**, **Tela Cheia Imersiva 0px (`F11`)** e **Popout para 2º Monitor** (move a própria view aberta sem gastar RAM extra).
- **Perfis Salvos**: 5 presets prontos de quantidade/layout + criação de perfis personalizados.

### 3. Estabilidade 24/7, Vigia de Palavras & Cofre DPAPI
- **Blindagem de GPU (`GpuGuard`)**: Flag `disable-gpu-process-crash-limit` impede fechamento noturno quando o monitor desliga ou o driver de vídeo reinicia, com fallback automático via software (`--no-gpu`) em caso de loop de falhas e reciclagem inteligente (`1,5×` acima da base).
- **Detector de WebSocket Morto (`liveness.js`)**: Monitora tráfego via CDP (com buffer de 0 bytes) e reconecta abas cujo socket caiu silenciosamente.
- **Wake-up Guard, Prevenção de Suspensão & Modo Eco (`1 FPS` na bandeja)**: Mantém os loops JS rodando sem atraso com uso mínimo de GPU/CPU e histórico completo em `⚙ → Histórico de Eventos`.
- **Vigia de Palavras (`watchers.js`)**: Scanner leve em *Isolated World* com alerta visual, Windows Toast e **Webhook do Discord** opcional.
- **Cofre de Senhas (`vault.js` via Windows DPAPI)**: Criptografa credenciais localmente na chave do seu usuário Windows, com preenchimento rápido (`Ctrl + Shift + L`) ou em lote pelo ícone de Chave.

---

## Como Baixar e Usar

### Opção 1 — Executável Pronto (`.exe` Portátil · Recomendado)
Não precisa instalar Node.js nem rodar comandos:
1. Vá na aba [**Releases**](https://github.com/Jotasiete7/PokeQuad-Deck/releases/latest) e baixe o executável compatível com o seu Windows:
   - **`PokeQuad-Deck-Portable.exe`** — para Windows **64 bits** (padrão).
   - **`PokeQuad-Deck-32bits-Portable.exe`** — para notebooks/PCs antigos com Windows **32 bits (`x86`)** ou até 4 GB de RAM (com ajuste automático Low-RAM).
2. Coloque o `.exe` em uma pasta dedicada (ex.: `D:\Jogos\PokeQuad\`) e dê **duplo clique**.
3. Ele criará automaticamente a pasta `./dados/` ao lado do `.exe` para guardar seus logins e configurações localmente.

### Opção 2 — Rodar pelo Código-Fonte (Desenvolvimento)
Caso baixe o código-fonte (`git clone` ou `Source code .zip`), é necessário instalar o [Node.js](https://nodejs.org/) e baixar o motor do Electron antes de abrir:

```bash
npm install
npm start
```

No modo código-fonte no Windows, execute `Criar-Atalho-Desktop.ps1` para gerar o atalho na Área de Trabalho ou clique em `iniciar.bat` (para gerar os `.exe` portáteis, rode `npm run build:exe` para 64 bits, `npm run build:exe32` para 32 bits ou `npm run build:all`).

## Atalhos Rápidos

| Atalho | Ação |
| :--- | :--- |
| `Alt + S` | Abrir / fechar a **Central Quad** (Sessão, Estoque, Shinies e Alertas) |
| `Alt + 0` | Grade Adaptativa (1 a 4 contas) |
| `Alt + 1..4` | Focar conta em tela cheia |
| `Alt + M` / `Alt + Shift + 1..4` | Layout Principal + Alts na lateral |
| `F11` | Modo Imersivo (100% tela cheia sem barra) |
| `Ctrl + Shift + L` | Preencher login salvo da conta ativa |
| `Ctrl + Alt + B` | **Boss Key** global (esconde tudo na bandeja e silencia áudio) |

---

## Backup Leve (`.zip`) & Portabilidade

Em **`⚙ → Exportar Backup Leve (.zip sem caches)...`**, o aplicativo sincroniza os cookies em disco e gera um arquivo `.zip` enxuto contendo configurações, perfis, diário de shinies e sessões das 4 contas, ignorando todas as pastas pesadas de cache (`Cache`, `Code Cache`, `GPUCache`, `ShaderCache`).

- **Restauração no mesmo PC/usuário Windows**: Com o PokeQuad fechado, extraia o conteúdo do `.zip` dentro da pasta `./dados/` — 100% das sessões logadas e o Cofre DPAPI voltam intactos.
- **Migração para outro PC**: Perfis, nomes, alertas, diário de shinies e `Local Storage` são restaurados normalmente; apenas as senhas do `vault.json` (protegidas pela chave DPAPI exclusiva do Windows de origem) precisam ser salvas novamente no novo computador.
- *Nota*: Os backups são específicos da estrutura limpa do **PokeQuad Deck** (`poke-slot-1..4`) e não importam arquivos `.idledeck` de terceiros.

---

## Estrutura do Projeto

```text
PokeQuad-Deck/
├── assets/                  # Ícones oficiais multi-resolução (.ico / .png)
├── src/
│   ├── main/
│   │   ├── main.js          # Orquestrador Electron, GpuGuard, geometria adaptativa, Popout e IPC
│   │   ├── hud.js           # Coletor passivo da HUD, autonomia de estoque e diário de Shinies
│   │   ├── config.js        # Persistência sanitizada de configurações, HUD e perfis
│   │   ├── liveness.js      # Detector de WebSocket morto via CDP Network (zero-buffer)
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
└── CHANGELOG.md             # Histórico detalhado de versões (v1.0.0 → v1.2.2)
```

## Segurança & Privacidade

- **Zero Macro & Zero Telemetria**: O coletor opera estritamente em modo somente-leitura (*Isolated World*), sem simular cliques ou enviar dados a servidores externos.
- **Sessões Blindadas**: Permissões de câmera, microfone e geolocalização são negadas por padrão, e navegações externas às rotas de jogo/OAuth abrem fora do aplicativo.
- **Dados Locais Ignorados no Git**: Toda a pasta `dados/` (`Cookies`, `Local Storage`, `config.json`, `events.json`, `shiny-diary.json`, `vault.json`) e arquivos `.zip`/`.lnk` estão bloqueados pelo `.gitignore`.
