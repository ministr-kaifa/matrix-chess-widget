# matrix-chess

Мультиплеерные шахматы в виджете Matrix.

Проект перенесён из [ministr-kaifa/matrix-chess-widget](https://github.com/ministr-kaifa/matrix-chess-widget).

В виджете можно начать партию с участником комнаты, посмотреть счёт встреч и отправить GIF с ходами после игры. На сайте также доступна игра вдвоём на одной доске. Звук можно отключить кнопкой «Звук».

`npm ci` устанавливает зависимости, `npm run dev` запускает локальную разработку, а `npm run build` собирает статику в `dist`. SourceCraft CI собирает `main` и публикует результат из ветки `release` на [SourceCraft Sites](https://puublic.sourcecraft.site/matrix-chess/).

Element встраивает виджет через iframe. [SourceCraft Sites запрещает iframe](https://sourcecraft.dev/portal/docs/en/sourcecraft/tutorials/sites), поэтому для встраивания нужен хостинг, который разрешает загрузку страницы в iframe.
