# Notas

App de notas em páginas e blocos, inspirado no jeito de trabalhar de editores como o Notion, feito para usar no **iPhone** como app instalado (PWA): abre em tela cheia, funciona **offline** e, com login, guarda as notas **na nuvem** para usar em qualquer aparelho.

Não precisa de build: são arquivos estáticos (`index.html`, `styles.css`, `app.js`, `sw.js`, `config.js`).

## Recursos

- **Botões em vez de comandos**: barra inferior (Páginas, Buscar, ＋, Nova página, Conta) e uma grade de blocos para tocar
- **Comece com / Modelos** em páginas vazias: Tarefas, Lista, Título, Foto, Subpágina; modelos de Diário, Semana, Reunião e Compras
- **Barra acima do teclado**: ＋ bloco, Aa (transformar), tarefa, lista, negrito, itálico, destaque, mover, OK
- **Páginas aninhadas** com ícone, capa, favoritos e caminho no topo
- **Blocos**: texto, títulos, tarefas, marcadores, numerada, alternável, citação, destaque, código, divisória, foto (galeria ou câmera) e subpágina
- **Alça ⋮⋮**: toque para transformar, duplicar, mover, colorir e apagar; arraste para reordenar
- **Login e sincronização** (opcional) com Supabase: notas e fotos em todos os aparelhos, funcionando offline e enviando as mudanças quando a internet volta
- **Busca**, **lixeira**, tema claro/escuro, **backup** em `.json` (com fotos) e exportação em Markdown
- No computador: comando `/`, atalhos de digitação (`#`, `-`, `1.`, `[]`, `>`, `"`, `---`, ```` ``` ````) e ⌘K para buscar

## Colocar no iPhone

1. Publique a pasta com HTTPS. No GitHub Pages: **Settings → Pages → Deploy from a branch**, escolha o branch e a pasta `/ (root)`.
2. No iPhone, abra o endereço no **Safari**.
3. Toque em **Compartilhar → Adicionar à Tela de Início**.

## Ativar o login (para as notas ficarem salvas na conta)

O login usa o [Supabase](https://supabase.com), que tem plano gratuito.

1. Crie uma conta e um projeto no Supabase.
2. Abra **SQL Editor → New query**, cole o conteúdo de [`supabase.sql`](supabase.sql) e toque em **Run**.
3. Em **Project Settings → API**, copie o **Project URL** e a chave **anon public**.
4. Cole os dois em [`config.js`](config.js) e publique, ou preencha direto no app em **Conta → Entrar ou criar conta**.
5. Em **Authentication → URL Configuration**, coloque o endereço do app (ex.: `https://SEU-USUARIO.github.io/notas/`) em **Site URL**, para os links de confirmação de e-mail abrirem o app.

Depois disso, toque em **Conta** no app e crie sua conta com e-mail e senha. As notas que já estavam no aparelho vão junto para a conta.

**Como funciona:** cada página é salva no aparelho (IndexedDB) e sincronizada com a tabela `notas_docs`. Se a mesma página for editada em dois aparelhos sem internet, fica a versão editada por último. Fotos vão para o bucket privado `notas`. As regras (RLS) do `supabase.sql` garantem que cada pessoa só acessa as próprias notas; a chave anon é pública por natureza.

## Rodar no computador

```bash
python3 -m http.server 8000
```

Abra `http://localhost:8000`.

## Publicar atualizações

Ao mudar os arquivos, aumente `VERSION` em `sw.js` (ex.: `notas-v3`) para os aparelhos baixarem a nova versão.

## Créditos

`vendor/supabase.js` é a biblioteca [supabase-js](https://github.com/supabase/supabase-js) (licença MIT, em `vendor/LICENSE-supabase`).
