# Kódaláírás — mit kell megvenned és mit kell beírnod

Az app kódja készen áll az aláírásra: a build attól a pillanattól aláírva jön ki,
hogy a titkok megvannak, és addig pontosan ugyanúgy jön ki, mint eddig. Egy
sornyi kódot sem kell írnod — csak tanúsítványt szerezni és beírni a GitHub
titkokat. Ez a fájl megmondja, hogy melyiket, mennyiért és hova.

---

## Előbb egy dolog, amire ne költs

Évekig az volt a tanács, hogy vegyél **EV** tanúsítványt (~€359+), mert attól a
Windows SmartScreen figyelmeztetése azonnal eltűnik. **Ez 2024-ben megszűnt.**
A Microsoft saját dokumentációja szerint ma az EV és a sima (OV) tanúsítvány
ugyanúgy, letöltésenként építi a hírnevet — az EV nem ugrik a sor elejére.

Tehát: a legdrágább tanúsítvány sem tünteti el a figyelmeztetést az első napon,
és a legolcsóbb is ugyanazt a hírnevet építi. **A legolcsóbb érvényes
tanúsítványt vedd meg.**

Amit az aláírás tényleg ad, azonnal:
- „Kiadó: Ismeretlen" helyett a te nevedet írja ki a Windows
- a Mac egyáltalán elindítja az appot, kerülőút nélkül
- senki nem tud úgy belenyúlni a telepítőbe, hogy az aláírás ne törjön el

---

## Windows — Certum Open Source, €49/év

Ez a te esetedben a helyes választás, mert a Halyra Focus **MIT licences és
nyilvános GitHubon** — pont erre a tanúsítványra jogosít.

- **Mi:** Certum *Open Source Code Signing in the Cloud*
- **Mennyi:** €49/év
- **Hol:** shop.certum.eu → Code Signing → Open Source Code Signing in the Cloud
- **Kell hozzá:** személyi okmány (egyéni, nem céges), és a nyilvános projekt
  linkje (a GitHub repo). 1–5 munkanap az ellenőrzés.
- **USB kulcs nem kell:** a kulcs a Certum felhőjében van (SimplySign).
- **A kiadó neve** így fog kinézni: `Open Source Developer, <a te neved>`.
- **Megkötés:** csak nem kereskedelmi, nyitott forráskódú szoftverre. Ha később
  fizetős lesz a Halyra Focus, át kell váltani Standard (OV) tanúsítványra.

### Mit kell tenned, ha megvan

A felhős kulcs úgy működik, hogy egy kis program (SimplySign Desktop) beteszi a
tanúsítványt a Windows tanúsítványtárába, és onnan éri el az aláíró. Ez a saját
Windows gépeden megy, nem a GitHubon — tehát itt te írod alá a telepítőt.

1. Telepítsd a **SimplySign Desktop**-ot, lépj be, aktiváld a tanúsítványt.
2. Keresd ki a tanúsítvány ujjlenyomatát (thumbprint):
   ```powershell
   Get-ChildItem Cert:\CurrentUser\My | Format-List Subject, Thumbprint
   ```
3. Buildelj aláírva:
   ```powershell
   $env:WIN_CERT_SHA1 = "<a thumbprint, szóközök nélkül>"
   $env:WIN_PUBLISHER_NAME = "Open Source Developer, <a te neved>"
   npm run dist:win
   ```
   A build kiírja: `• signing: Windows: certificate from the machine store`.
4. Ellenőrizd:
   ```powershell
   Get-AuthenticodeSignature .\dist\HalyraFocus-Setup.exe | Format-List Status, SignerCertificate
   ```
   `Status: Valid` kell.
5. Töltsd fel a release-be az aláírt telepítőt (a GitHub automatikusan készített
   aláíratlan példány helyére), és futtasd le a hashek frissítéséhez:
   `node tools/checksums.js dist`

---

## Windows, a másik út — Azure Artifact Signing, ~$10/hó

Ez azért jó, mert **a GitHubon ír alá, automatikusan**, tehát nem neked kell
minden kiadásnál a gépedhez ülni. Viszont a jogosultság szűkebb:

- **Cégnek:** USA, Kanada, **EU** (tehát Magyarország is), UK — de a cégnek
  **legalább 3 év igazolható működése** kell. A Halyra csak akkor jöhet szóba,
  ha bejegyzett cég és megvan a 3 év.
- **Magánszemélynek:** csak USA és Kanada. Neked egyénileg **nem jár.**
- **Mennyi:** $9.99/hó, 5000 aláírás (≈$120/év).
- Az azonosítás 1–20 munkanap.

Ha ez megy, akkor csak titkokat kell beírnod (lentebb), kódot nem.

**Ingyenes út, ha a fentiek nem jönnek össze:** a **SignPath Foundation**
nyílt forráskódú projekteknek ingyen ír alá. Jelentkezni kell, és elfogadni,
hogy az ő folyamatuk szerint épül a build.

---

## macOS — Apple Developer Program, $99/év

Itt nincs alternatíva. Aláírás **és** notarizálás is kell: a csak aláírt app is
elakad az első indításnál.

1. developer.apple.com → Apple Developer Program, $99/év. Az azonosítás
   személyi okmánnyal megy, cégnél D-U-N-S számmal.
2. Hozz létre egy **Developer ID Application** tanúsítványt, és exportáld
   `.p12`-be jelszóval.
3. Az App Store Connectben csinálj egy **API kulcsot** (Keys → App Store
   Connect API): letöltesz egy `.p8` fájlt, és kapsz egy Key ID-t meg egy
   Issuer ID-t. Ez kell a notarizáláshoz.

---

## A GitHub titkok — ide kell beírni

**Settings → Secrets and variables → Actions → New repository secret.**

A kódba egyik sem kerül bele, és nekem **egyiket se küldd el** — ezeket neked
kell beírnod a GitHub felületén.

### macOS

| Titok neve | Mi legyen benne |
|---|---|
| `APPLE_TEAM_ID` | a 10 karakteres Team ID (ez kapcsolja be az egészet) |
| `APPLE_CERT_P12` | a `.p12` fájl base64-ben: `base64 -i cert.p12 \| pbcopy` |
| `APPLE_CERT_PASSWORD` | a `.p12` jelszava |
| `APPLE_API_KEY_P8` | a `.p8` fájl base64-ben |
| `APPLE_API_KEY_ID` | a kulcs ID-je (10 karakter) |
| `APPLE_API_ISSUER` | az Issuer ID (UUID) |

Ha csak az `APPLE_TEAM_ID` van meg, a build aláír, de nem notarizál, és ezt
ki is írja a logba. Notarizáláshoz mind a hat kell.

### Windows (csak az Azure úthoz)

| Titok neve | Mi legyen benne |
|---|---|
| `AZURE_SIGN_ENDPOINT` | pl. `https://weu.codesigning.azure.net` |
| `AZURE_CODE_SIGNING_ACCOUNT` | a Trusted Signing account neve |
| `AZURE_CERT_PROFILE` | a certificate profile neve |
| `AZURE_TENANT_ID` | az Entra alkalmazásé |
| `AZURE_CLIENT_ID` | az Entra alkalmazásé |
| `AZURE_CLIENT_SECRET` | az Entra alkalmazásé |
| `WIN_PUBLISHER_NAME` | a tanúsítvány CN-je, pontosan |

A Certum felhős úthoz **nem kell GitHub titok** — az a saját gépeden megy.

---

## Mi történik ezek után magától

- A build minden titok nélkül is lefut, és aláíratlan telepítőt ad — ahogy eddig.
- Amint a titkok megvannak, ugyanaz a `npm run dist:*` aláír, és a CI logban ott
  lesz, hogy mivel (`• signing: …`), plusz egy külön lépés visszaolvassa a
  telepítőből, hogy tényleg aláírt-e. Így sosem hiszed azt, hogy aláírt, ha nem az.
- Minden kiadáshoz megy egy `SHA256SUMS.txt`, és a hashek a release leírásában
  is ott vannak. Ez az, ami **ma, tanúsítvány nélkül is** véd: aki akarja,
  ellenőrizheti, hogy amit letöltött, az a mi buildünk.
- A Mac aláírás bekapcsolásakor az ad-hoc aláírás magától félreáll, és
  bekapcsol a hardened runtime a megfelelő entitlementekkel (a böngészőfülek
  olvasásához kell az Apple Events engedély — ez már be van állítva).

---

## Amivel évente számolj

A 2026 márciusi szabály szerint egy új tanúsítvány legfeljebb kb. **460 napig**
érvényes, az Apple tagság pedig éves. Tehát ez évente egy visszatérő feladat,
nem egyszeri. A **timestamp** miatt viszont a már kiadott telepítők az után is
érvényesek maradnak, hogy a tanúsítvány lejárt — ez be van állítva.
