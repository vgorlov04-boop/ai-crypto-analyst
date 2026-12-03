# AI Crypto Analyst Mobile

Отдельная сборка приложения на Vite + React + Capacitor. Интерфейсные компоненты, рыночные типы, форматирование и серверный fee API переиспользуются из корневого проекта; интерфейс сайта Next.js остаётся отдельным.

## Установка и запуск

```sh
cd apps/mobile
yarn install
yarn dev
```

Для production-проверки веб-части:

```sh
yarn build
```

В dev-режиме запросы `/api/*` проксируются к текущему сайту Vercel. Для другого API-сервера можно задать `VITE_API_BASE_URL`.

### Аккаунт и персональные комиссии

Нативная оболочка использует OAuth через системный браузер и одноразовый PKCE-обмен с сервером. Opaque access token хранится в iOS Keychain или Android Keystore, а сервер сохраняет только его SHA-256-хэш. Токен передаётся только на HTTPS-маршруты управления ключами и персональными комиссиями. Веб-вход остаётся на Auth.js cookie-сессии.

Первый вход через Google или GitHub создаёт аккаунт. Для работы аккаунта на сервере нужны PostgreSQL, Auth.js `AUTH_SECRET`, `AUTH_GOOGLE_ID`/`AUTH_GOOGLE_SECRET` и/или `AUTH_GITHUB_ID`/`AUTH_GITHUB_SECRET`, а также `ARBITRAGE_CREDENTIALS_ENCRYPTION_KEY`. OAuth callback URL: `/api/auth/callback/google` и `/api/auth/callback/github`. После отдельной публикации backend Android/iOS OAuth вернётся по custom URL scheme `com.aicryptoanalyst.mobile://auth/callback`.

Создавайте ключи бирж с правами только на чтение. Приложение обращается к fee endpoints; запросов торговли, переводов и вывода средств нет. Фактические права API-ключа зависят от настроек на стороне биржи и подтверждаются пользователем при вводе. Не добавляйте секреты в `VITE_*`, клиентскую сборку или APK. `VITE_API_BASE_URL` задаёт только публичный URL backend и не является хранилищем секретов.

## Android и iOS

Нативные проекты уже созданы в `android/` и `ios/`.

```sh
yarn build
yarn cap sync
yarn cap open android
yarn cap open ios
```

### Локальный Android APK

Установите Android Studio, Android SDK Platform 36 и JDK 17. В **Settings → Build, Execution, Deployment → Build Tools → Gradle → Gradle JDK** выберите JDK 17: установленный Android Studio JBR 25 несовместим с текущим wrapper Gradle 8.14.3. Затем из `apps/mobile`:

```powershell
yarn install
yarn build
yarn cap sync android
cd android
.\gradlew.bat assembleDebug
```

Debug APK появится в `android/app/build/outputs/apk/debug/app-debug.apk`. Для личной стабильной сборки в Android Studio выберите **Build → Generate Signed Bundle / APK → APK**, создайте локальный keystore и храните его отдельно от проекта. Установочный APK будет в `android/app/build/outputs/apk/release/`.

Текущие параметры debug-сборки: `applicationId` `com.aicryptoanalyst.mobile`, версия `1.0.4`, `versionCode` `5`. При последующих обновлениях установленного APK увеличивайте `versionCode`. В релизе оставлена выключенной минификация, чтобы сохранить предсказуемую работу WebView и Capacitor-плагинов.

Для iOS сборки и подписи нужен Mac с Xcode; на Windows можно редактировать проект и веб-часть, но нельзя собрать или подписать iOS-приложение.

`appId` в `capacitor.config.ts` сейчас задан как `com.aicryptoanalyst.mobile` и должен быть окончательно утверждён до публикации в магазинах.
