# Växeln hallå

En chatt där du kan ha **flera samtal igång samtidigt** med samma person, ett per *spår*, så att olika sammanhang hålls isär.

MVP byggd med Vite + React och Supabase (databas, mejlinloggning och realtid). Hostas gratis på GitHub Pages.

## Funktioner

- Chattar med flera personer: vänsterpanelen listar alla medlemmar, och varje chatt har egna spår
- Spårväxlare överst: aktivt spår i mitten och grannspåren med ‹ › på sidorna, svep på mobil
- Olästa-räknare per spår, plus totalt antal i fliktiteln
- Realtidsuppdatering för meddelanden och spår
- Flytta ett meddelande till ett annat spår (⇄) om det hamnade fel
- Avsluta/arkivera spår och öppna dem igen (ett nytt meddelande öppnar spåret automatiskt)
- Byt namn på spår, ta bort egna meddelanden
- Inloggning med magisk länk via mejl, och bara adresser i `members` släpps in
- Man ser bara de chattar man själv är med i (Row Level Security)
- Mobilanpassad, ljust och mörkt läge

## Kom igång

### 1. Supabase

1. Skapa ett gratis projekt på [supabase.com](https://supabase.com).
2. **SQL Editor → New query**: klistra in hela [`supabase/schema.sql`](supabase/schema.sql) och kör den.
3. Lägg in medlemmar (gemener i mejladressen). Alla medlemmar kan chatta med varandra:
   ```sql
   insert into public.members (email, display_name) values
     ('du@example.com', 'Du'),
     ('kompis@example.com', 'Kompis');
   ```
4. **Authentication → URL Configuration**:
   - *Site URL*: `https://<ditt-github-namn>.github.io/<repo>/`
   - *Redirect URLs*: lägg till samma URL plus `http://localhost:5173/` för lokal utveckling.
5. **Project Settings → API**: kopiera *Project URL* och *anon public key*.

### 2. Lokalt

```bash
cp .env.example .env.local   # fyll i URL och anon key
npm install
npm run dev
```

### 3. Deploy till GitHub Pages

1. I repot på GitHub: **Settings → Secrets and variables → Actions → Variables**, och lägg till:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`

   (Anon-nyckeln är gjord för att ligga i webbläsaren. Skyddet ligger i Row Level Security i databasen.)
2. **Settings → Pages → Source: GitHub Actions**.
3. Pusha till `main`, så bygger och publicerar workflowet sidan.

## Datamodell

| Tabell | Innehåll |
|---|---|
| `members` | Vilka mejladresser som får vara med, och deras visningsnamn |
| `conversations` | En chatt mellan två medlemmar (skapas via `open_conversation()`) |
| `tracks` | Spår i en chatt: titel, avslutat, senaste aktivitet |
| `messages` | Meddelanden, kopplade till ett spår |
| `track_reads` | När varje person senast läste varje spår (för olästa-markeringar) |

## Idéer framåt

- Pushnotiser (PWA + Web Push)
- Hänvisa till ett meddelande i ett annat spår
- AI-förslag på vilket spår ett nytt meddelande hör till
- Bilder och länkförhandsvisning
- Gruppchattar (fler än två i samma chatt)
