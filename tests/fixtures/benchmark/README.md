# Russian speech fixtures

Ten clips of the [FLEURS](https://huggingface.co/datasets/google/fleurs) `ru_ru` test set at revision `70bb2e84b976b7e960aa89f1c648e09c59f894dd`, by Google, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Changed: re-encoded from WAV to mono Ogg Opus at 24 kbit/s and renamed.

| File | FLEURS file | Reference text |
|---|---|---|
| 01-poverkhnost-luny.ogg | 5003222412721201715.wav | Поверхность Луны состоит из камней и пыли. Внешний слой Луны называется корой. |
| 02-apia-stolitsa-samoa.ogg | 14944374722951253383.wav | Апиа – столица Самоа. Город расположен на острове Уполу и имеет население чуть менее 40 000 жителей. |
| 03-klaviatura-i-tekhnologii.ogg | 3179403413055814710.wav | Можно только гадать, что станет с клавиатурой, с появлением более новых технологий. |
| 04-strekozy-i-podenki.ogg | 11228434236630208774.wav | Стрекозы и поденки являются единственными насекомыми, которые не могут складывать крылья назад. |
| 05-shengenskaya-zona.ogg | 15486131025854816578.wav | Но Шенгенская зона в этом плане функционирует как единая страна. |
| 06-ne-stanet-proshchaniem.ogg | 17470378300644042595.wav | "Это не станет прощанием. Это закрытие одной главы и открытие новой." |
| 07-termin-zhuk.ogg | 4617748510394424716.wav | Термин "жук" используется энтомологами формально для обозначения группы насекомых. |
| 08-zemlya-dvizhetsya.ogg | 7320542684398584698.wav | Это кажется разумной идеей, потому что мы не чувствуем, что Земля движется, не так ли? |
| 09-ptitsy-kak-dinozavry.ogg | 7845069817689735197.wav | Но еще можно многое сказать о птицах, которые всё ещё выглядят как динозавры. |
| 10-lyzhnyi-marshrut.ogg | 925957722491074475.wav | Представьте, что лыжный маршрут — это пешеходный маршрут. |

Accuracy is measured on the whole test set (775 clips), not on these ten: see [the decision log](../../../docs/decision-log.md#russian-accuracy-on-fleurs-onnx-linux-x64).
