# Notas

App de notas em páginas e blocos, inspirado no fluxo de trabalho de editores como o Notion, feito para usar no **iPhone** como app instalado (PWA): abre em tela cheia, funciona **offline** e guarda tudo **no próprio aparelho**.

Sem dependências e sem build: são só arquivos estáticos (`index.html`, `styles.css`, `app.js`, `sw.js`).

## Recursos

- **Páginas aninhadas** com árvore no menu lateral, ícone (emoji), capa, favoritos e caminho (breadcrumb)
- **Editor em blocos**: texto, títulos 1–3, tarefas, lista com marcadores, lista numerada, alternável (toggle), citação, destaque (callout), código, divisória, imagem e subpágina
- **Comando `/`** para inserir ou transformar blocos
- **Atalhos de digitação**: `#`, `##`, `###`, `-`, `1.`, `[]`, `>`, `"`, `---`, ```` ``` ````
- **Formatação** de seleção: negrito, itálico, sublinhado, tachado, código, destaque, link
- **Alça ⋮⋮**: toque para transformar, duplicar, mover, colorir e apagar; arraste para reordenar
- **Barra acima do teclado** no iPhone (inserir bloco, tarefa, lista, título, B, I, mover, OK)
- **Busca** em títulos e conteúdo (⌘K no computador)
- **Lixeira** com restaurar e desfazer
- **Tema** claro, escuro ou automático
- **Backup**: exportar e importar `.json`; exportar página como Markdown
- Colar texto com várias linhas vira blocos (entende markdown simples); colar ou escolher fotos cria blocos de imagem (comprimidas)

## Como colocar no iPhone

1. Publique a pasta em qualquer hospedagem estática com HTTPS. Com o GitHub Pages:
   **Settings → Pages → Build and deployment → Deploy from a branch**, escolha o branch e a pasta `/ (root)`.
2. No iPhone, abra o endereço no **Safari**.
3. Toque em **Compartilhar → Adicionar à Tela de Início**.

Depois disso o app abre como um app normal, sem a barra do navegador, e funciona sem internet.

> Os dados ficam no armazenamento local do app no iPhone. Faça backups de vez em quando em **Ajustes → Exportar**.

## Rodar no computador

```bash
python3 -m http.server 8000
```

Abra `http://localhost:8000`.

## Publicar atualizações

Ao mudar os arquivos, aumente `VERSION` em `sw.js` (ex.: `notas-v2`) para os aparelhos baixarem a nova versão.
