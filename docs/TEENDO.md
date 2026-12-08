# Amit neked kell megcsinálni

Minden más kész: a kód, a tesztek, a weboldal, a Mac/Windows/Android build,
az adatbázis. Ez a lista az, amit én nem tudok elvégezni helyetted — mert
fizetni kell érte, vagy mert a te személyazonosságod kell hozzá.

---

## 1. Kódaláíró tanúsítvány — €49/év (ez az egyetlen igazán fontos)

Enélkül is kiadható az app, csak a Windows „Ismeretlen kiadó" figyelmeztetést
ír ki, a Mac pedig kerülőutat kér a felhasználótól.

- **Mit vegyél:** Certum *Open Source Code Signing in the Cloud*, €49/év
- **Hol:** shop.certum.eu → Code Signing
- **Mit kell hozzá:** személyi okmány és a GitHub repo linkje (1–5 munkanap)
- **Utána:** a `docs/ALAIRAS.md` pontról pontra leírja, melyik titkot hova kell
  beírni a GitHubon (Settings → Secrets and variables → Actions). Négy mező,
  5 perc. Kódot nem kell írni: a build onnantól aláírva jön ki.

**A titkokat te írod be, nekem soha ne küldd el őket.**

Ha Macre is hivatalos aláírást szeretnél: Apple Developer Program, $99/év.
Ez külön döntés, ráér később — a `docs/ALAIRAS.md` ezt is leírja.

---

## 2. Opcionális, bármikor ráér

- **Saját domain** — most `tibi772.github.io/halyra-focus/` alatt fut. Ha veszel
  egyet, csak írd be a `website-src/site.config.json` `domain` mezőjébe.
- **Google Search Console** — ha be akarod méretni a keresési forgalmat, a
  kapott ellenőrző kódot írd a `site.config.json` `verify.google` mezőjébe.
- **Play Console** ($25, egyszeri) — csak ha az Androidot a Play áruházba is
  fel akarod tenni. Az APK a GitHub release-ből enélkül is telepíthető.

---

## Amit nem kell csinálnod

Nincs API-kulcs, nincs havidíjas szolgáltatás, nincs beállítandó szerver.
Az asszisztens a saját géped processzorán fut, nem küld sehova semmit, és nem
kerül semmibe. A Supabase ingyenes csomagja elég a szinkronhoz és a
ranglistához.
