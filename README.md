# Nicolômetro 💗

Site para acompanhar o humor da Nicole (1–10), sincronizado em tempo real entre você e ela.

## Como colocar no ar

### 1) Criar o projeto Firebase (grátis, 2 min)

1. Vai em https://console.firebase.google.com → **Add project** → dá um nome (ex: `nicolometro`) → pode desativar Google Analytics.
2. No menu lateral, **Build → Realtime Database → Create Database** → escolhe a região → começa em **test mode** (depois a gente aperta as regras).
3. No menu lateral, clica na engrenagem ⚙️ → **Project settings** → role até **Your apps** → clica no ícone `</>` (web) → dá um apelido → **Register app**.
4. Copia o objeto `firebaseConfig` que aparece e cola em [`firebase-config.js`](firebase-config.js) substituindo os placeholders.

### 2) (Opcional, mas recomendado) Regras da database

Em **Realtime Database → Rules**, cola isso pra qualquer um poder ler/escrever só no nó `mood`:

```json
{
  "rules": {
    "mood": {
      ".read": true,
      ".write": true
    }
  }
}
```

> Como o site é público, qualquer um que tiver o link pode mudar o humor. Pra uma versão fechada depois, dá pra ligar o Firebase Auth (login com Google) e restringir pelo UID de vocês dois.

### 3) Publicar no GitHub Pages

```bash
git init
git add .
git commit -m "nicolômetro inicial"
git branch -M main
git remote add origin https://github.com/SEU_USUARIO/nicolometro.git
git push -u origin main
```

No GitHub: **Settings → Pages → Source: Deploy from a branch → Branch: `main` / root → Save**.
Em ~1 min o site tá em `https://SEU_USUARIO.github.io/nicolometro/`.

## Sala de cinema 🍿

`cinema.html` é uma sala só para duas pessoas, com login. Para os dois assistirem no celular, entre como **Transmissão** no computador: é um terceiro lugar que só passa o filme e aproveita o login já salvo no navegador. Dois modos:

- **Transmitir minha tela:** imagem e som vão direto de um navegador pro outro (WebRTC), com voz junto. Só do computador.
- **Netflix, Prime, Disney+ e parecidos:** bloqueiam a captura (a tela sai preta). Cada um abre o filme na própria conta e vocês combinam o play pela voz.

### Ligar a sala (uma vez só, no [console do Firebase](https://console.firebase.google.com))

1. **Authentication → Começar → E-mail/senha → Ativar.**
2. **Authentication → Users → Adicionar usuário:** crie as duas contas, com a senha que vocês combinaram. Os e-mails são só nomes de usuário, não precisam existir:
   - `nicoly@nicolometro.example.com`
   - `caique@nicolometro.example.com`
3. **Realtime Database → Regras:** depois de criar as contas, acrescente o bloco `cinema`. O `mood` continua como está.

```json
{
  "rules": {
    "mood": {
      ".read": true,
      ".write": true
    },
    "cinema": {
      ".read": "auth != null && (auth.token.email === 'nicoly@nicolometro.example.com' || auth.token.email === 'caique@nicolometro.example.com')",
      ".write": "auth != null && (auth.token.email === 'nicoly@nicolometro.example.com' || auth.token.email === 'caique@nicolometro.example.com')"
    }
  }
}
```

A senha nunca vai no código: o repositório é público. Para trocar, apague e recrie a conta em **Users**.

### Se não conectar entre as duas casas

Algumas redes (principalmente 4G/5G) bloqueiam a conexão direta e precisam de um servidor TURN. Crie um em um provedor e salve os dados no **Realtime Database**, em `cinema/config/iceServers/0`, com as chaves `urls`, `username` e `credential`. Não coloque essa senha no código: o repositório é público.

## Como funciona

- O humor fica salvo num nó `mood` do Realtime Database.
- Quando ela mexe no slider e clica em **Salvar**, grava `{ level, updatedAt }`.
- Qualquer navegador aberto no site atualiza na hora via `onValue` (listener do Firebase).
