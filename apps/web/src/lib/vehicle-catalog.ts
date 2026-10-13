export interface BrandOption {
  id: string;
  name: string;
}

export type BrandModelMap = Record<string, string[]>;

export const VEHICLE_BRANDS: BrandOption[] = [
  { id: 'toyota', name: 'Toyota' },
  { id: 'mazda', name: 'Mazda' },
  { id: 'renault', name: 'Renault' },
  { id: 'chevrolet', name: 'Chevrolet' },
  { id: 'hyundai', name: 'Hyundai' },
  { id: 'kia', name: 'Kia' },
  { id: 'volkswagen', name: 'Volkswagen' },
  { id: 'bmw', name: 'BMW' },
  { id: 'ford', name: 'Ford' },
  { id: 'nissan', name: 'Nissan' },
  { id: 'suzuki', name: 'Suzuki' },
  { id: 'jac', name: 'JAC' },
  { id: 'honda', name: 'Honda' },
  { id: 'mercedes', name: 'Mercedes-Benz' },
  { id: 'audi', name: 'Audi' },
  { id: 'otro', name: 'Otro' },
];

export const VEHICLE_MODELS_BY_BRAND: BrandModelMap = {
  toyota: ['Corolla', 'Hilux', 'Yaris', 'RAV4', 'Fortuner', 'Prius'],
  mazda: ['CX-5', '3', '2', 'CX-3', 'CX-30', 'BT-50'],
  renault: ['Duster', 'Sandero', 'Logan', 'Stepway', 'Captur', 'Koleos'],
  chevrolet: ['Onix', 'Spark', 'Tracker', 'Sail', 'Cruze', 'Captiva'],
  hyundai: ['Tucson', 'i20', 'Accent', 'Creta', 'Santa Fe', 'Elantra'],
  kia: ['Rio', 'Sportage', 'Picanto', 'Seltos', 'Cerato', 'Sorento'],
  volkswagen: ['Gol', 'Tiguan', 'Polo', 'Virtus', 'Nivus', 'Jetta'],
  bmw: ['X3', 'X1', 'X5', 'Serie 3', 'Serie 5', 'iX3'],
  ford: ['Fiesta', 'Focus', 'EcoSport', 'Ranger', 'Explorer', 'Territory'],
  nissan: ['Versa', 'Sentra', 'X-Trail', 'Qashqai', 'Frontier', 'Kicks'],
  suzuki: ['Vitara', 'Swift', 'Jimny', 'SX4', 'Baleno', 'Grand Vitara'],
  jac: ['T6', 'S2', 'S3', 'S7', 'JS4', 'JS8'],
  honda: ['Civic', 'Accord', 'CR-V', 'HR-V', 'Fit', 'WR-V'],
  mercedes: ['Clase C', 'Clase A', 'GLA', 'GLC', 'GLE', 'Sprinter'],
  audi: ['A3', 'A4', 'Q3', 'Q5', 'Q7', 'A6'],
  otro: [],
};

export const VEHICLE_COLORS = [
  'Blanco',
  'Negro',
  'Gris',
  'Plata',
  'Azul',
  'Azul oscuro',
  'Rojo',
  'Verde',
  'Beige',
  'Dorado',
  'Marrón',
  'Naranja',
  'Amarillo',
  'Otro',
] as const;
