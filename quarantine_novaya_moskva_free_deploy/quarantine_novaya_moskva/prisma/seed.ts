import { PrismaClient, ItemType } from "@prisma/client";
const db = new PrismaClient();
async function main() {
  const locations = [
    ["shelter","Убежище «Рассвет»","Последний безопасный опорный пункт.",0,2,2],
    ["metro","Станция метро «Сокольники»","Тёмные тоннели и первые следы заражения.",2,1,2],
    ["hospital","Городская больница №17","Медикаменты ещё могут быть внутри.",3,3,1],
    ["market","Черкизовский рынок","Много припасов. Много мародёров.",4,4,3],
    ["factory","Завод «Красный Октябрь»","Промышленная зона, заражение высокое.",5,5,4],
    ["checkpoint","Военный блокпост","Военные не доверяют незнакомцам.",3,0,4]
  ] as const;
  for (const [id,name,description,danger,x,y] of locations)
    await db.gameLocation.upsert({where:{id},update:{},create:{id,name,description,danger,x,y}});
  const items = [
    ["pipe","Ржавая труба","Тяжёлая труба ближнего боя.",ItemType.WEAPON,8,3,25],
    ["pistol","Пистолет ПМ","Старый, но надёжный пистолет.",ItemType.WEAPON,15,2,120],
    ["jacket","Кожаная куртка","Немного защищает от укусов.",ItemType.ARMOR,4,2,70],
    ["medkit","Аптечка","Восстанавливает здоровье.",ItemType.MEDICAL,35,1,45],
    ["scrap","Металлолом","Основа для самодельного снаряжения.",ItemType.RESOURCE,0,1,8],
    ["antiseptic","Антисептик","Помогает снизить заражение.",ItemType.MEDICAL,10,1,30]
  ] as const;
  for (const [slug,name,description,type,power,weight,price] of items)
    await db.item.upsert({where:{slug},update:{},create:{slug,name,description,type,power,weight,price}});
}
main().finally(()=>db.$disconnect());
