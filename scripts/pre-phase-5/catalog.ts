import type { UnitInput } from "../../src/shared/catalog/types";

export const units = {
  PCS: { name: "قطعة", symbol: "PCS", dimension: "count" },
  G: { name: "جرام", symbol: "G", dimension: "mass" },
  KG: { name: "كيلوجرام", symbol: "KG", dimension: "mass" },
  TON: { name: "طن", symbol: "TON", dimension: "mass" },
  L: { name: "لتر", symbol: "L", dimension: "volume" },
  ML: { name: "ملليلتر", symbol: "ML", dimension: "volume" },
  M: { name: "متر", symbol: "M", dimension: "length" },
  PKG: { name: "عبوة", symbol: "PKG", dimension: "count" },
  BAG: { name: "كيس", symbol: "BAG", dimension: "count" },
  SACK: { name: "جوال", symbol: "SACK", dimension: "count" },
  CTN: { name: "كرتونة", symbol: "CTN", dimension: "count" },
  ROLL: { name: "لفة", symbol: "ROLL", dimension: "count" },
  PLT: { name: "باليت", symbol: "PLT", dimension: "count" },
} satisfies Record<string, UnitInput>;

export const brands = {
  NILE: "النيل",
  SANABEL: "سنابل الخير",
  HABBA: "حبة وبركة",
  DAR: "مكرونة الدار",
  WADI: "مطاحن الوادي",
  RURAL: "غذاء الريف",
};

export const categories = [
  ["RAW", "المواد الخام"],
  ["GRAIN", "الحبوب", "RAW"],
  ["RAW-RICE", "الأرز الخام", "GRAIN"],
  ["WHEAT", "القمح", "GRAIN"],
  ["RAW-FLOUR", "الدقيق والسميد الخام", "RAW"],
  ["INGREDIENTS", "الإضافات الغذائية", "RAW"],
  ["RAW-PULSES", "البقوليات الخام", "RAW"],
  ["FINISHED", "المنتجات تامة الصنع"],
  ["RICE", "الأرز المعبأ", "FINISHED"],
  ["WHITE", "الأرز الأبيض", "RICE"],
  ["BASMATI", "الأرز البسمتي", "RICE"],
  ["PASTA", "المكرونة", "FINISHED"],
  ["LONG", "المكرونة الطويلة", "PASTA"],
  ["SHORT", "المكرونة القصيرة", "PASTA"],
  ["FLOUR", "الدقيق", "FINISHED"],
  ["BAKERY", "دقيق المخبوزات", "FLOUR"],
  ["PASTRY", "دقيق الحلويات", "FLOUR"],
  ["GENERAL", "الدقيق متعدد الاستخدامات", "FLOUR"],
  ["GROCERY", "السلع الغذائية", "FINISHED"],
  ["SUGAR", "السكر", "GROCERY"],
  ["PULSES", "البقوليات", "GROCERY"],
  ["SALT", "الملح", "GROCERY"],
  ["STARCH", "النشا", "GROCERY"],
  ["PACKAGING", "مواد التعبئة والتغليف"],
  ["BAGS", "الأكياس البلاستيكية", "PACKAGING"],
  ["SACKS", "الأجولة", "PACKAGING"],
  ["CARTONS", "الكراتين", "PACKAGING"],
  ["LABELS", "الملصقات", "PACKAGING"],
  ["WRAP", "مواد التغليف", "PACKAGING"],
  ["SUPPLIES", "مستلزمات التشغيل"],
  ["CLEAN", "أدوات النظافة", "SUPPLIES"],
  ["SAFETY", "معدات السلامة", "SUPPLIES"],
  ["SPARES", "قطع الغيار", "SUPPLIES"],
  ["CONSUMABLES", "المستهلكات", "SUPPLIES"],
  ["RETIRED", "عبوات متوقفة", "PACKAGING"],
] as const;

type Unit = keyof typeof units;
type Brand = keyof typeof brands;
type Category = typeof categories[number][0];
type Section = "RM" | "FG" | "PKG" | "SUP";
export type Packs = Partial<Record<Unit, string>>;

export type Product = readonly [
  sku: string, name: string, description: string, base: Unit, onHand: string | null,
  brand?: Brand, packs?: Packs, noBarcode?: boolean, inactive?: boolean,
];

type ProductGroup = { site: Section; zone: string; category: Category; products: readonly Product[] };

export const groups: readonly ProductGroup[] = [
  { site: "RM", zone: "RICE", category: "RAW-RICE", products: [
    ["RICE-PADDY-001", "أرز شعير محلي", "أرز مصري بقشرته يُحفظ سائبا قبل الفرز والتقشير.", "KG", "14200"],
    ["RICE-WHT-001", "أرز أبيض خام", "أرز مصري أبيض غير معبأ مخصص للفرز والتعبئة.", "KG", "18500"],
    ["RICE-BAS-001", "أرز بسمتي خام", "حبوب بسمتي طويلة تُفحص قبل التعبئة في أكياس التجزئة.", "KG", "6150.250"],
    ["RICE-BRK-001", "أرز كسر", "كسر أرز أبيض مفروز لتجهيز الخلطات الاقتصادية.", "KG", "2750"],
  ]},
  { site: "RM", zone: "WHEAT", category: "WHEAT", products: [
    ["WHEAT-LOCAL", "قمح محلي", "حبوب قمح محلية جافة تُحفظ في منطقة جيدة التهوية.", "KG", "11280.125"],
    ["WHEAT-DURUM", "قمح صلب", "قمح صلب مرتفع البروتين مخصص لتجهيز خامات المكرونة.", "KG", "12450.750"],
  ]},
  { site: "RM", zone: "FLOUR", category: "RAW-FLOUR", products: [
    ["FLOUR-RAW", "دقيق قمح خام", "دقيق قمح أبيض للتعبئة بعد مراجعة تقرير الفحص.", "KG", "10340.125"],
    ["FLOUR-WHOLE-RAW", "دقيق قمح كامل خام", "دقيق خام يحتفظ بالنخالة ويخزن منفصلا عن الدقيق الأبيض.", "KG", "1940"],
  ]},
  { site: "RM", zone: "SEMOLINA", category: "RAW-FLOUR", products: [
    ["SEMOLINA-DURUM", "سميد القمح الصلب", "سميد أصفر بحبيبات منتظمة مخصص لتصنيع المكرونة.", "KG", "7250.500"],
  ]},
  { site: "RM", zone: "DRY", category: "INGREDIENTS", products: [
    ["STARCH-RAW", "نشا الذرة الخام", "نشا غذائي ناعم يُحفظ في عبوات محكمة بعيدا عن الرطوبة.", "KG", "1375.500"],
    ["SUGAR-RAW", "سكر خام", "سكر حبيبي سائب مخصص للتنقية والتعبئة.", "KG", "8340"],
    ["SALT-RAW", "ملح طعام خام", "ملح غذائي ناعم مخصص للتعبئة في أكياس التجزئة.", "KG", "3190.125"],
  ]},
  { site: "RM", zone: "PULSES", category: "RAW-PULSES", products: [
    ["LENTIL-RAW", "عدس أصفر خام", "عدس مجروش سائب يمر بفرز الشوائب قبل التعبئة.", "KG", "4620"],
    ["FAVA-RAW", "فول جاف خام", "فول جاف متوسط الحبة يورد سائبا لخط التعبئة.", "KG", "2990.750"],
    ["BEAN-RAW", "فاصوليا بيضاء خام", "فاصوليا جافة بيضاء تُفرز حسب حجم الحبة.", "KG", "2375"],
  ]},
  { site: "FG", zone: "RICE", category: "WHITE", products: [
    ["RICE-PREM-1K", "أرز أبيض فاخر 1 كجم", "أرز أبيض قصير الحبة معبأ لمحال التجزئة.", "BAG", "2600", "SANABEL", { CTN: "10", PLT: "500" }],
    ["RICE-PREM-5K", "أرز أبيض فاخر 5 كجم", "كيس عائلي من الأرز الأبيض الفاخر للاستهلاك المنزلي.", "BAG", "830", "SANABEL", { CTN: "4", PLT: "160" }],
    ["RICE-ECON-10K", "أرز اقتصادي 10 كجم", "أرز متوسط الحبة في كيس مناسب لمحال التموين.", "BAG", "520", "HABBA", { PLT: "80" }],
    ["RICE-MED-2K", "أرز مصري متوسط الحبة 2 كجم", "أرز مصري مغسول ومفروز في عبوة عائلية.", "BAG", "1120", "RURAL", { CTN: "6", PLT: "300" }],
  ]},
  { site: "FG", zone: "RICE", category: "BASMATI", products: [
    ["RICE-BAS-1K", "أرز بسمتي طويل الحبة 1 كجم", "بسمتي طويل الحبة في كيس محكم مناسب للتجزئة.", "BAG", "1850", "HABBA", { CTN: "10", PLT: "500" }],
    ["RICE-BAS-5K", "أرز بسمتي طويل الحبة 5 كجم", "بسمتي طويل الحبة في عبوة عائلية مزدوجة الطبقة.", "BAG", "605", "HABBA", { CTN: "4", PLT: "160" }],
    ["RICE-GOLD-2K", "أرز بسمتي ذهبي طويل الحبة معبأ في كيس عائلي محكم الغلق 2 كجم", "بسمتي مبخر بلون ذهبي مخصص لوجبات الأرز المتبلة.", "BAG", "360", "HABBA", { CTN: "6", PLT: "240" }],
  ]},
  { site: "FG", zone: "PASTA", category: "SHORT", products: [
    ["PASTA-RING-400", "مكرونة خواتم 400 جرام", "حلقات مكرونة صغيرة تناسب الشوربة والسلطات.", "PKG", "4100", "DAR", { CTN: "20", PLT: "1000" }],
    ["PASTA-MARM-400", "مكرونة مرمرية 400 جرام", "مكرونة قصيرة مجوفة مناسبة للطواجن والصلصات.", "PKG", "2800", "DAR", { CTN: "20", PLT: "1000" }],
    ["PASTA-ORZO-400", "مكرونة لسان عصفور 400 جرام", "مكرونة صغيرة تشبه حبة الأرز للشوربة والتحمير.", "PKG", "4900", "NILE", { CTN: "24", PLT: "1200" }],
    ["PASTA-BOW-500", "مكرونة فيونكة 500 جرام", "مكرونة على شكل فيونكة، تعبأ بعد استبعاد القطع المكسورة.", "PKG", "860", "DAR", { CTN: "16", PLT: "640" }],
    ["PASTA-SPIRAL-500", "مكرونة حلزونية 500 جرام", "مكرونة حلزونية قصيرة ملائمة للسلطات والصلصات.", "PKG", "1370", "DAR", { CTN: "16", PLT: "640" }],
    ["PASTA-SHELL-400", "مكرونة أصداف 400 جرام", "أصداف صغيرة من سميد القمح في عبوات للتجزئة.", "PKG", null, "DAR", { CTN: "20" }],
  ]},
  { site: "FG", zone: "PASTA", category: "LONG", products: [
    ["PASTA-VERM-200", "مكرونة شعرية 200 جرام", "شعرية رفيعة للتحمير والطهي مع الأرز.", "PKG", "3500", "NILE", { CTN: "30", PLT: "1500" }],
    ["PASTA-FETT-500", "مكرونة شرائط 500 جرام", "شرائط مكرونة عريضة تُحفظ في كراتين مقاومة للضغط.", "PKG", "96", "DAR", { CTN: "12", PLT: "480" }],
  ]},
  { site: "FG", zone: "FLOUR", category: "GENERAL", products: [
    ["FLOUR-WHT-1K", "دقيق أبيض فاخر 1 كجم", "دقيق أبيض ناعم في كيس ورقي للمطبخ المنزلي.", "BAG", "2350", "WADI", { CTN: "10", PLT: "500" }],
    ["FLOUR-WHOLE-5K", "دقيق قمح كامل 5 كجم", "دقيق قمح بنخالته لصنع الخبز الأسمر في عبوة عائلية.", "BAG", "290", "WADI", { CTN: "4", PLT: "160" }],
  ]},
  { site: "FG", zone: "FLOUR", category: "BAKERY", products: [
    ["FLOUR-BAKE-25K", "دقيق مخبوزات 25 كجم", "دقيق مرتفع البروتين في جوال مخصص للمخابز.", "SACK", "640", "WADI", { PLT: "40" }],
    ["FLOUR-BAKE-50K", "دقيق مخبوزات 50 كجم", "جوال دقيق للمخابز التي تعمل بدفعات كبيرة.", "SACK", "410", "WADI", { PLT: "20" }],
    ["FLOUR-PIZZA-10K", "دقيق بيتزا 10 كجم", "دقيق مخصص لعجائن البيتزا طويلة التخمير للمطاعم.", "BAG", "195", "WADI", { PLT: "80" }],
  ]},
  { site: "FG", zone: "FLOUR", category: "PASTRY", products: [
    ["FLOUR-CAKE-1K", "دقيق حلويات 1 كجم", "دقيق ناعم منخفض البروتين للكيك والبسكويت.", "BAG", "1600", "SANABEL", { CTN: "10", PLT: "500" }],
  ]},
  { site: "FG", zone: "GROCERY", category: "SUGAR", products: [
    ["SUGAR-1K", "سكر أبيض 1 كجم", "سكر أبيض حبيبي في أكياس للتجزئة.", "BAG", "5200", "NILE", { CTN: "10", PLT: "500" }],
    ["SUGAR-5K", "سكر أبيض 5 كجم", "سكر مكرر في أكياس عائلية محكمة اللحام.", "BAG", "1240", "NILE", { CTN: "4", PLT: "160" }],
  ]},
  { site: "FG", zone: "GROCERY", category: "PULSES", products: [
    ["LENTIL-500", "عدس أصفر 500 جرام", "عدس أصفر مجروش ومفروز للشوربة والطهي.", "BAG", "1750", "RURAL", { CTN: "20", PLT: "800" }],
    ["FAVA-500", "فول تدميس 500 جرام", "فول جاف متوسط الحبة منتقى للتدميس المنزلي.", "BAG", "1200", "RURAL", { CTN: "20", PLT: "800" }],
    ["BEAN-500", "فاصوليا بيضاء 500 جرام", "فاصوليا جافة مفروزة حسب الحجم ومعبأة للبيع بالتجزئة.", "BAG", "870", "RURAL", { CTN: "20", PLT: "800" }],
    ["CHICKPEA-500", "حمص جاف 500 جرام", "حبوب حمص جافة منتقاة للتسوية والتحضير المنزلي.", "BAG", "18", "HABBA", { CTN: "20" }],
  ]},
  { site: "FG", zone: "GROCERY", category: "SALT", products: [
    ["SALT-500", "ملح طعام 500 جرام", "ملح طعام ناعم في كيس صغير محكم.", "BAG", "2200", "RURAL", { CTN: "24", PLT: "960" }],
  ]},
  { site: "FG", zone: "GROCERY", category: "STARCH", products: [
    ["STARCH-250", "نشا ذرة 250 جرام", "نشا ذرة ناعم للحلويات والصلصات في عبوة صغيرة.", "PKG", "1920", "RURAL", { CTN: "24", PLT: "960" }],
  ]},
  { site: "PKG", zone: "BAGS", category: "BAGS", products: [
    ["BAG-RICE-1K", "كيس تعبئة أرز 1 كجم", "كيس مطبوع من البولي إيثيلين يصلح لملامسة الأغذية.", "PCS", "25000", undefined, { PKG: "100", CTN: "1000" }],
    ["BAG-RICE-5K", "كيس تعبئة أرز 5 كجم", "كيس مطبوع بسمك معزز للأوزان العائلية.", "PCS", "12000", undefined, { PKG: "100", CTN: "1000" }],
    ["BAG-RICE-10K", "كيس تعبئة أرز 10 كجم", "كيس متعدد الطبقات يتحمل وزن الأرز أثناء التداول.", "PCS", "4900", undefined, { PKG: "50", CTN: "500" }],
    ["BAG-PASTA-400", "عبوة مكرونة 400 جرام", "عبوة شفافة مطبوعة لمقاس التجزئة على خط المكرونة.", "PCS", "31000", undefined, { PKG: "100", CTN: "1000" }],
  ]},
  { site: "PKG", zone: "SACKS", category: "SACKS", products: [
    ["SACK-FLOUR-25K", "جوال تعبئة دقيق 25 كجم", "جوال منسوج مبطن لحماية الدقيق من الرطوبة.", "PCS", "6600", undefined, { PKG: "50" }],
    ["SACK-FLOUR-50K", "جوال تعبئة دقيق 50 كجم", "جوال منسوج معزز القاعدة للنقل إلى المخابز.", "PCS", "3800", undefined, { PKG: "50" }],
  ]},
  { site: "PKG", zone: "CARTONS", category: "CARTONS", products: [
    ["CTN-PASTA", "كرتونة تعبئة مكرونة", "كرتونة مموجة تُخزن مفرودة وتتسع لعبوات المكرونة الطويلة.", "PCS", "3200", undefined, { PKG: "25" }],
    ["CTN-RICE", "كرتونة تعبئة أرز", "كرتونة مزدوجة الجدار لشحن أكياس الأرز الصغيرة.", "PCS", "2540", undefined, { PKG: "25" }],
  ]},
  { site: "PKG", zone: "LABELS", category: "LABELS", products: [
    ["LABEL-INFO", "ملصق بيانات المنتج", "ملصق لبيان الوزن الصافي وتاريخ التعبئة على الأكياس.", "PCS", "18000", undefined, { ROLL: "1000" }],
    ["LABEL-LOT", "ملصق تشغيلة للتتبع", "ملصقات لآخر إصدار من أرقام التشغيلات، وتنفد دوريا أثناء التعبئة.", "PCS", "0", undefined, { ROLL: "500" }],
  ]},
  { site: "PKG", zone: "WRAP", category: "WRAP", products: [
    ["WRAP-HEAT", "رول تغليف حراري", "فيلم حراري على لفة لتجميع عبوات التجزئة.", "ROLL", "180", undefined, { CTN: "6" }],
    ["WRAP-STRETCH", "رول استرتش للتغليف", "فيلم مطاطي لتثبيت كراتين الشحن على الباليت.", "ROLL", "145", undefined, { CTN: "6" }],
    ["TAPE-CLEAR", "شريط لاصق للتعبئة", "شريط شفاف لإغلاق الكراتين قبل الشحن.", "ROLL", "720", undefined, { CTN: "36" }],
    ["PALLET-WOOD", "باليت خشبي", "باليت خشبي قابل لإعادة الاستخدام في تخزين الكراتين.", "PLT", "270"],
    ["STRAP-PP", "رباط بلاستيكي لتثبيت الكراتين", "رباط بولي بروبيلين يقطع بالطول لتثبيت الطرود.", "M", "360.500"],
  ]},
  { site: "PKG", zone: "LABELS", category: "RETIRED", products: [
    ["LABEL-OLD", "ملصق عبوة بتصميم سابق", "ملصق لتصميم قديم توقف استخدامه بعد تحديث بيانات العبوة.", "PCS", null, undefined, undefined, true, true],
  ]},
  { site: "SUP", zone: "SAFETY", category: "SAFETY", products: [
    ["GLOVE-FOOD", "قفازات حماية غذائية", "قفازات للاستعمال مرة واحدة عند تداول الأغذية.", "PCS", "4950", undefined, { PKG: "100", CTN: "1000" }],
    ["MASK-WORK", "كمامات للعاملين", "كمامات للاستخدام اليومي في مناطق التعبئة.", "PCS", "2750", undefined, { PKG: "50" }],
    ["CAP-WORK", "غطاء رأس للعاملين", "أغطية شعر خفيفة للدخول إلى مناطق التداول الغذائي.", "PCS", "3200", undefined, { PKG: "100" }],
    ["APRON-FOOD", "مريلة واقية قابلة للغسل", "مريلة للعاملين في تنظيف المعدات والمناولة.", "PCS", "42"],
  ]},
  { site: "SUP", zone: "CLEAN", category: "CLEAN", products: [
    ["SANITIZER", "مطهر أسطح", "مطهر لمناطق العمل يُصرف بوحدة اللتر وفقا لتعليمات العبوة.", "L", "85.750", undefined, { ML: "0.001" }],
    ["CLEANER", "سائل تنظيف صناعي", "سائل لإزالة بقايا الدقيق من المعدات قبل التطهير.", "L", "132.500", undefined, { ML: "0.001" }],
    ["BRUSH", "فرشاة تنظيف", "فرشاة واسعة مخصصة لتنظيف الأرضيات والممرات.", "PCS", "28"],
  ]},
  { site: "SUP", zone: "SPARES", category: "SPARES", products: [
    ["BELT", "حزام ناقل احتياطي", "حزام احتياطي لسيور مناولة العبوات المغلقة.", "PCS", "3", undefined, undefined, true],
    ["SEALER-LEGACY", "سخان ماكينة لحام قديمة", "قطعة غيار لماكينة تعبئة خرجت من الخدمة.", "PCS", null, undefined, undefined, true, true],
  ]},
  { site: "SUP", zone: "CONSUMABLES", category: "CONSUMABLES", products: [
    ["WASTE-BAG", "أكياس مخلفات صناعية", "أكياس سميكة لجمع مخلفات التغليف من مناطق التشغيل.", "PCS", "740", undefined, { PKG: "25" }],
    ["TOWEL-ROLL", "لفة مناديل صناعية", "مناديل ماصة لتجفيف أسطح المناولة بعد التنظيف.", "ROLL", "38", undefined, { CTN: "6" }],
  ]},
];

type Family = {
  sku: string; name: string; variantName: string; description: string; category: Category;
  zone: string; base: Unit;
  sizes: readonly (readonly [suffix: string, weight: string, base: Unit, packs: Packs, onHand: string])[];
};

export const families: readonly Family[] = [
  {
    sku: "RICE-NILE", name: "أرز النيل المصري", variantName: "أرز النيل المصري", category: "WHITE",
    description: "أرز أبيض مصري قصير الحبة بأحجام للتجزئة والجملة.", zone: "RICE", base: "BAG",
    sizes: [
      ["1K", "1 كجم", "BAG", { CTN: "10", PLT: "500" }, "8500"],
      ["5K", "5 كجم", "BAG", { CTN: "4", PLT: "160" }, "2200"],
      ["10K", "10 كجم", "BAG", { PLT: "80" }, "820"],
      ["25K", "25 كجم", "SACK", { PLT: "40" }, "570"],
    ],
  },
  {
    sku: "PASTA-SPAG", name: "مكرونة إسباجتي النيل", variantName: "مكرونة إسباجتي", category: "LONG",
    description: "إسباجتي من سميد القمح الصلب في عبوات بأوزان مختلفة.", zone: "PASTA", base: "PKG",
    sizes: [
      ["400G", "400 جرام", "PKG", { CTN: "20", PLT: "1000" }, "14500"],
      ["500G", "500 جرام", "PKG", { CTN: "16", PLT: "640" }, "2260"],
      ["1K", "1 كجم", "PKG", { CTN: "10", PLT: "400" }, "1350"],
    ],
  },
  {
    sku: "FLOUR-NILE", name: "دقيق النيل متعدد الاستخدامات", variantName: "دقيق النيل", category: "GENERAL",
    description: "دقيق قمح أبيض للمطبخ المنزلي والمخابز، بأكياس وأجولة.", zone: "FLOUR", base: "BAG",
    sizes: [
      ["1K", "1 كجم", "BAG", { CTN: "10", PLT: "500" }, "3900"],
      ["5K", "5 كجم", "BAG", { CTN: "4", PLT: "160" }, "1260"],
      ["25K", "25 كجم", "SACK", { PLT: "40" }, "920"],
      ["50K", "50 كجم", "SACK", { PLT: "20" }, "245"],
    ],
  },
  {
    sku: "PASTA-PENNE", name: "مكرونة قلم النيل", variantName: "مكرونة قلم", category: "SHORT",
    description: "مكرونة قلم قصيرة من سميد القمح، ملائمة للطواجن والصلصات.", zone: "PASTA", base: "PKG",
    sizes: [
      ["400G", "400 جرام", "PKG", { CTN: "24", PLT: "960" }, "7500"],
      ["500G", "500 جرام", "PKG", { CTN: "18", PLT: "720" }, "1640"],
      ["1K", "1 كجم", "PKG", { CTN: "10", PLT: "400" }, "950"],
    ],
  },
];
