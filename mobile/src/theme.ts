// Тема Amanat Residence: тёплый бумажный фон, серифные заголовки Fraunces (вес 400),
// интерфейс на Inter, тонкие серо-зелёные рамки. Цвет почти отсутствует:
// синий — только обводка действий, единственная заливка — тёмная (кнопка «Открыть»).
export const colors = {
  parchment: '#fefffc', // фон экрана
  paper: '#ffffff', // карточки
  linen: '#f9faf7', // поля ввода, подложки
  ink: '#171717',
  graphite: '#2c2c2c', // заголовки
  charcoal: '#444141', // основной текст
  ash: '#646464', // второстепенный текст
  fog: '#b4b8b4',
  mist: '#dee2de', // рамки
  twilight: '#282834',
  dusk: '#1f1f29', // единственная заливка
  signal: '#41a1cf', // обводка действий
  cerulean: '#0081c0', // редкая «атмосферная» поверхность
  danger: '#a8432c',
};

export const fonts = {
  serif: 'Fraunces_400Regular',
  serifMedium: 'Fraunces_500Medium',
  sans: 'Inter_400Regular',
  sansMedium: 'Inter_500Medium',
  sansSemi: 'Inter_600SemiBold',
};

export const radius = { button: 8, card: 12, large: 16, surface: 24, pill: 50 };

export const shadow = {
  shadowColor: '#000',
  shadowOpacity: 0.08,
  shadowRadius: 5,
  shadowOffset: { width: 0, height: 4 },
  elevation: 2,
};

export const money = (n: number) =>
  `${Number(n).toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: 2 })} сом`;
