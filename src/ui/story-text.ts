// Words of the fire story. {placeholders} are filled from the incident's own numbers.

import type { Lang } from "../i18n";

export type ChapterId = "open" | "first" | "run" | "peak" | "night" | "drones" | "response" | "severity" | "after" | "end";

export const STORY: Record<Lang, Record<ChapterId, [title: string, body: string]> & { reported: string; nearest: string }> = {
  en: {
    open: ["{name}", "{region}. This replay is rebuilt from {pixels} fire pixels seen on {passes} satellite passes, a Sentinel-2 burn scar and hourly airport weather.{reported}"],
    first: ["First sight", "{sat} sees the fire at {when}. White and yellow is fresh fire. It cools to red, then to black burnt ground, over about 12 hours. Each dot is one 375 m satellite pixel."],
    run: ["The run", "{detail}. Watch the front move. The satellite passes are the measurements; the motion between them is filled in."],
    peak: ["Peak power", "{detail}. The fire power chart adds up every pixel on each pass. The smoke drifts on the wind measured at {station}."],
    night: ["It runs at night", "{detail}. Dry night air keeps the fire moving while aircraft are grounded. The sky follows the real position of the sun."],
    drones: ["Drones on the hot spots", "A simulated fleet is sent to the strongest hot spots after every satellite pass. The camera shows the real burn data as heat: try the other palettes, or EO for an ordinary view."],
    response: ["Rehearsing the response", "Tankers shuttle between the real air base and the most active front in daylight, dropping red retardant or water. Crews and dozers cut line from the back of the fire. Every unit is simulated."],
    severity: ["How badly it burned", "Sentinel-2 shows how much living vegetation each patch lost. Red and purple lost the most; green barely burned."],
    after: ["Before and after", "Slide between the satellite images from before and after the fire. The Analysis menu also has the arrival-time map and daily perimeters."],
    end: ["Your turn", "Drag the timeline, click an event, hover the ground to see when it burned. The tag beside each number says whether it was measured, worked out or simulated."],
    reported: " Agencies reported {r} acres; this reconstruction finds {a} acres.",
    nearest: "the nearest airport",
  },
  pt: {
    open: ["{name}", "{region}. Esta reconstituição usa {pixels} pixels de fogo vistos em {passes} passagens de satélite, a cicatriz do Sentinel-2 e o tempo de hora em hora no aeroporto.{reported}"],
    first: ["O primeiro sinal", "O {sat} vê o fogo em {when}. Branco e amarelo é fogo recente. Ele esfria para vermelho e depois para o preto da área queimada em cerca de 12 horas. Cada ponto é um pixel de satélite de 375 m."],
    run: ["O avanço", "{detail}. Veja a frente se mover. As passagens de satélite são as medições; o movimento entre elas é preenchido."],
    peak: ["O pico de potência", "{detail}. O gráfico de potência soma todos os pixels de cada passagem. A fumaça segue o vento medido em {station}."],
    night: ["Ele corre à noite", "{detail}. O ar seco da noite mantém o fogo em movimento enquanto as aeronaves estão no chão. O céu segue a posição real do sol."],
    drones: ["Drones sobre os focos", "Uma frota simulada é enviada aos focos mais fortes após cada passagem de satélite. A câmera mostra os dados reais da queima como calor: experimente as outras paletas, ou EO para uma imagem comum."],
    response: ["O ensaio do combate", "Aviões vão e voltam entre a base aérea real e a frente mais ativa durante o dia, lançando retardante vermelho ou água. Brigadas e tratores abrem linha a partir da retaguarda do fogo. Todas as unidades são simuladas."],
    severity: ["O quanto queimou", "O Sentinel-2 mostra quanta vegetação viva cada trecho perdeu. Vermelho e roxo perderam mais; verde quase não queimou."],
    after: ["Antes e depois", "Deslize entre as imagens de satélite de antes e depois do fogo. O menu Análise também traz o mapa de hora de chegada e os perímetros diários."],
    end: ["Agora é com você", "Arraste a linha do tempo, clique em um evento, passe o cursor no terreno para ver quando queimou. A etiqueta ao lado de cada número diz se ele foi medido, calculado ou simulado."],
    reported: " Os órgãos oficiais informaram {r} acres; esta reconstituição encontra {a} acres.",
    nearest: "um aeroporto próximo",
  },
  es: {
    open: ["{name}", "{region}. Esta reconstrucción usa {pixels} píxeles de fuego vistos en {passes} pasadas de satélite, la cicatriz de Sentinel-2 y el tiempo hora a hora del aeropuerto.{reported}"],
    first: ["La primera señal", "{sat} ve el fuego el {when}. Blanco y amarillo es fuego reciente. Se enfría a rojo y luego al negro del suelo quemado en unas 12 horas. Cada punto es un píxel de satélite de 375 m."],
    run: ["La carrera", "{detail}. Mire cómo avanza el frente. Las pasadas de satélite son las mediciones; el movimiento entre ellas se rellena."],
    peak: ["La potencia máxima", "{detail}. El gráfico de potencia suma todos los píxeles de cada pasada. El humo sigue el viento medido en {station}."],
    night: ["Corre de noche", "{detail}. El aire seco de la noche mantiene el fuego en marcha mientras las aeronaves están en tierra. El cielo sigue la posición real del sol."],
    drones: ["Drones sobre los focos", "Una flota simulada va a los focos más fuertes tras cada pasada de satélite. La cámara muestra los datos reales de la quema como calor: pruebe las otras paletas, o EO para una imagen normal."],
    response: ["El ensayo de la respuesta", "Los aviones van y vienen entre la base aérea real y el frente más activo durante el día, lanzando retardante rojo o agua. Brigadas y topadoras abren línea desde la cola del fuego. Todas las unidades son simuladas."],
    severity: ["Cuánto se quemó", "Sentinel-2 muestra cuánta vegetación viva perdió cada zona. Rojo y morado perdieron más; verde apenas ardió."],
    after: ["Antes y después", "Deslice entre las imágenes de satélite de antes y después del incendio. El menú Análisis también tiene el mapa de hora de llegada y los perímetros diarios."],
    end: ["Ahora usted", "Arrastre la línea de tiempo, haga clic en un evento, pase el cursor por el terreno para ver cuándo ardió. La etiqueta junto a cada número dice si se midió, se calculó o se simuló."],
    reported: " Las agencias informaron {r} acres; esta reconstrucción encuentra {a} acres.",
    nearest: "el aeropuerto más cercano",
  },
};
