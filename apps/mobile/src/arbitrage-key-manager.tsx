export function ArbitrageKeyManager({ open }: {
  open: boolean
}) {
  return <section hidden={!open} className="arb-key-manager" aria-label="Подключение API-ключей бирж">
    <div className="arb-fees-title">Персональные комиссии аккаунта</div>
    <p className="text-xs text-muted-foreground">
      Серверное подключение ключей доступно через веб-кабинет после входа. OAuth-сессия пока не связана с нативной оболочкой; это приложение не запрашивает, не читает и не отправляет ключи. Продолжайте использовать публичные ставки и ручные комиссии; неизвестные значения не считаются нулевыми.
    </p>
    <p className="text-xs text-muted-foreground">
      Старое зашифрованное локальное хранилище, если оно есть на устройстве, оставлено без изменений и не загружается в память приложения.
    </p>
  </section>
}
