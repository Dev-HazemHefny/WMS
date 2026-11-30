// Actual React DOM + contextBridge + SQLite checks; launched by run-desktop-qa.cjs.
const {app}=require("electron"),fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {monitorEventLoopDelay}=require("node:perf_hooks");
const profile=process.env.WMS_QA_PROFILE;
const evidencePrefix=process.env.WMS_QA_EVIDENCE_PREFIX||"phase5-stage4";
if(!/^(?:phase3-stage[78]|phase4-stage7|phase5-stage4)(?:-baseline)?$/.test(evidencePrefix))throw Error("Invalid QA evidence prefix");
if(!profile||path.dirname(path.resolve(profile))!==path.resolve(os.tmpdir())||!/^warehouse-desktop-test-[a-z0-9]+$/i.test(path.basename(profile)))throw Error("A disposable QA profile is required");
app.setPath("userData",profile);app.disableHardwareAcceleration();
const deadline=setTimeout(()=>{console.error("Warehouse UI timed out");app.exit(1);},170000);
const steps=[
  ["setup",async function(){
    const wait=async(test,label)=>{const until=Date.now()+10000;while(Date.now()<until){if(test())return;await new Promise(resolve=>setTimeout(resolve,30));}throw Error("Timed out: "+label+" | "+document.body.innerText.slice(-1800));};
    const check=(value,label)=>{if(!value)throw Error(label);window.__qa.checks.push(label);};
    const find=(text,scope=document)=>Array.from(scope.querySelectorAll("button,a")).find(node=>node.textContent.trim()===text);
    const operationRows=()=>Array.from(document.querySelectorAll('table[aria-label="مستندات المخزون وجلسات الجرد"] tbody tr'));
    const operationRow=id=>operationRows().find(row=>row.cells[0].textContent===id);
    const waitForAction=(text,scope)=>wait(()=>{const root=scope();return root && find(text,root)?.matches(":enabled");},text);
    const click=async(text,scope=document)=>{const node=find(text,scope);if(!node||node.disabled)throw Error("Missing/enabled control: "+text);node.click();await new Promise(resolve=>setTimeout(resolve,50));};
    const confirmStock=async(text,scope)=>{
      const action=find(text,scope);
      if(!action?.matches(":enabled"))throw Error("Missing/enabled control: "+text);
      action.click();
      const label={"اعتماد":"تأكيد الاعتماد","إلغاء":"تأكيد الإلغاء","عكس المستند":"تأكيد العكس"}[text];
      const dialog=()=>document.querySelector('[role="dialog"]');
      await waitForAction(label,dialog);
      find(label,dialog()).click();
    };
    const setControl=(node,value)=>{const prototype=node.tagName==="SELECT"?HTMLSelectElement.prototype:node.tagName==="TEXTAREA"?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(prototype,"value").set.call(node,value);node.dispatchEvent(new Event("input",{bubbles:true}));node.dispatchEvent(new Event("change",{bubbles:true}));};
    const fill=async(selector,value,scope=document)=>{const node=scope.querySelector(selector);if(!node)throw Error("Missing input "+selector);setControl(node,value);await new Promise(resolve=>setTimeout(resolve,25));};
    const submit=async(form)=>{form.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));await new Promise(resolve=>setTimeout(resolve,60));};
    const route=async(target,title)=>{location.hash=target;await wait(()=>document.querySelector(".page-title h2")?.textContent===title,title);await wait(()=>!document.querySelector(".state-card[role=status]"),"route data "+target);};
    window.__qa={wait,check,find,click,confirmStock,fill,setControl,submit,route,operationRows,operationRow,waitForAction,checks:[]};
    await wait(()=>document.querySelector(".login-card button:not(:disabled)"),"initial setup");
    await fill('[name="name"]',"ui-admin");await fill('[name="password"]',"test-password-123");await submit(document.querySelector(".login-card form"));
    await wait(()=>document.querySelector(".side-nav"),"authenticated shell");
    const api=window.warehouse;
    const b=await api.warehouses.branches.create({code:"UI_BASE",name:"الفرع الأساسي"});
    const w=await api.warehouses.warehouses.create({branchId:b.id,code:"UI_WH",name:"المخزن التجريبي"});
    const root=await api.warehouses.locations.create({warehouseId:w.id,code:"ZONE",name:"منطقة التجربة",locationType:"zone",isStockable:true});
    const child=await api.warehouses.locations.create({warehouseId:w.id,parentId:root.id,code:"BIN",name:"خانة التجربة",locationType:"bin"});
    let ancestor=child.id;
    for(let i=0;i<12;i++)ancestor=(await api.warehouses.locations.create({warehouseId:w.id,parentId:ancestor,code:"DEEP_"+i,name:"مستوى "+i,locationType:"shelf"})).id;
    const category=await api.catalog.categories.create({code:"UI",name:"أصناف التجربة"}),unit=await api.catalog.units.create({name:"قطعة",symbol:"pc",dimension:"count"});
    const longName = "صنف التجربة للاستخدام في المخازن المركزية ومواقع التخزين الفرعية ومراجعة الأرصدة اليومية";
    const product=(await api.catalog.products.create({name:longName,sku:"UI_SKU",productType:"simple",categoryId:category.id,baseUnitId:unit.id,allowDecimalQuantity:false})).product;
    await api.identity.add({name:"ui-clerk",password:"test-password-456",roles:["clerk"]});
    Object.assign(window.__qa,{b,w,root,child,product,deep:ancestor,item:(await api.inventory.execute({op:"items"})).rows[0].id});
    check(document.documentElement.dir==="rtl","Arabic RTL shell");
  }],
  ["branches",async function(){
    const q=window.__qa,{wait,check,click,fill,submit,route}=q;
    await click("الفروع",document.querySelector(".side-nav"));await wait(()=>document.querySelector(".page-title h2")?.textContent==="الفروع","branch sidebar");
    check(document.querySelector('a[href="#/branches"]').classList.contains("active"),"Branch active navigation");
    await click("إضافة فرع");let dialog=document.querySelector('[role="dialog"]');
    check(dialog.contains(document.activeElement),"Dialog receives keyboard focus");
    await fill('[name="code"]',"UI_NEW",dialog);await fill('[name="name"]',"فرع واجهة",dialog);await fill('[name="phone"]',"01012345678",dialog);await submit(dialog);
    await wait(()=>!document.querySelector('[role="dialog"]')&&document.querySelector("tbody")?.textContent.includes("فرع واجهة"),"branch create");check(true,"Branch create through React form");
    await fill('.search-field input',"UI_NEW");await wait(()=>document.querySelectorAll("tbody tr").length===1&&document.querySelector("tbody").textContent.includes("فرع واجهة"),"branch search");check(true,"Branch search by code");
    await click("تعديل");dialog=document.querySelector('[role="dialog"]');await fill('[name="name"]',"فرع واجهة معدل",dialog);await submit(dialog);await wait(()=>!document.querySelector('[role="dialog"]')&&document.querySelector("tbody")?.textContent.includes("فرع واجهة معدل"),"branch edit");check(true,"Versioned branch edit");
    await click("تعطيل");await click("تأكيد تغيير الحالة",document.querySelector('[role="dialog"]'));await wait(()=>!document.querySelector('[role="dialog"]')&&document.querySelector("tbody")?.textContent.includes("غير نشط"),"branch deactivate");check(true,"Branch status confirmation");
    const branch=(await window.warehouse.warehouses.branches.list({search:"UI_NEW"})).items[0];q.branch=branch;
    await fill('.filters select',"active");await wait(()=>!document.querySelector("tbody"),"status filter");check(true,"Branch status filter");await fill('.filters select',"all");await wait(()=>document.querySelector("tbody"),"restore filter");
    // The UI captured this version before an independent authorized edit.
    await window.warehouse.warehouses.branches.update({id:branch.id,expectedVersion:branch.version,code:branch.code,name:"تحديث مستقل"});
    await click("تعديل");dialog=document.querySelector('[role="dialog"]');await fill('[name="name"]',"تعديل قديم",dialog);await submit(dialog);await wait(()=>dialog.textContent.includes("تغيّرت البيانات"),"version conflict");check(true,"Stale version conflict is actionable");
    await click("إعادة تحميل البيانات الحالية",dialog);await wait(()=>!document.querySelector('[role="dialog"]')&&document.querySelector("tbody")?.textContent.includes("تحديث مستقل"),"conflict reload");
    await fill('.search-field input',"");await wait(()=>document.querySelector("tbody")?.textContent.includes("الفرع الأساسي"),"clear search");
    const baseRow=Array.from(document.querySelectorAll("tbody tr")).find(row=>row.textContent.includes("الفرع الأساسي"));await click("التفاصيل والمخازن",baseRow);await wait(()=>document.querySelector('[role="dialog"]')?.textContent.includes("المخزن التجريبي"),"associated warehouses");check(true,"Branch details link associated Warehouse");await click("إغلاق",document.querySelector('[role="dialog"]'));
    await route("/branches","الفروع");
  }],
  ["pagination",async function(){
    const {wait,check,click,fill}=window.__qa;
    for(let i=0;i<16;i++)await window.warehouse.warehouses.branches.create({code:"PAGE_"+String(i).padStart(2,"0"),name:"فرع صفحات "+i});
    await fill('.search-field input',"PAGE_");await wait(()=>document.querySelectorAll("tbody tr").length===15,"first page");await click("التالي");await wait(()=>document.querySelectorAll("tbody tr").length===1,"next page");check(true,"Server-paginated Branch results");
    await click("السابق");await wait(()=>document.querySelectorAll("tbody tr").length===15,"previous page");check(true,"Previous page navigation");
  }],
  ["warehouses",async function(){
    const q=window.__qa,{wait,check,click,fill,submit,route}=q;
    await route("/warehouses","المخازن");await click("إضافة مخزن");let dialog=document.querySelector('[role="dialog"]');await wait(()=>dialog.querySelectorAll('select[name="branchId"] option').length>1,"active branches");
    check(!Array.from(dialog.querySelectorAll('select option')).some(node=>node.textContent.includes("تحديث مستقل")),"Inactive branch excluded from creation");
    await fill('[name="code"]',"UI_CREATED",dialog);await fill('[name="name"]',"مخزن الواجهة",dialog);await fill('[name="branchId"]',q.b.id,dialog);await submit(dialog);await wait(()=>!document.querySelector('[role="dialog"]')&&document.querySelector("tbody")?.textContent.includes("مخزن الواجهة"),"Warehouse create");check(true,"Warehouse creation with active owning branch");
    q.created=(await window.warehouse.warehouses.warehouses.list({search:"UI_CREATED"})).items[0];
    await fill('.search-field input',"UI_CREATED");await wait(()=>document.querySelectorAll("tbody tr").length===1,"Warehouse search");check(true,"Warehouse search by code");await fill('.filters select',"inactive");await wait(()=>!document.querySelector("tbody"),"Warehouse status filter");check(true,"Warehouse status filter");await fill('.filters select',"all");await fill('.search-field input',"");
    await route(`/warehouses/${q.created.id}`,q.created.name);await click("تعديل المخزن");dialog=document.querySelector('[role="dialog"]');await fill('[name="name"]',"مخزن واجهة معدل",dialog);await submit(dialog);await wait(()=>!document.querySelector('[role="dialog"]')&&document.querySelector('.page-title h2')?.textContent==="مخزن واجهة معدل","Warehouse metadata edit");q.created.name="مخزن واجهة معدل";check(true,"Versioned Warehouse metadata edit");
    await route(`/warehouses/${q.w.id}`,q.w.name);await wait(()=>document.body.textContent.includes("الموقع الافتراضي"),"Warehouse details");check(document.body.textContent.includes("الفرع الأساسي"),"Warehouse details display owner and default");
    await click("تعطيل المخزن");await click("تأكيد تغيير الحالة",document.querySelector('[role="dialog"]'));await wait(()=>document.querySelector('[role="dialog"]')?.textContent.includes("عطّل المواقع التابعة"),"lifecycle restriction");check(true,"Backend lifecycle restriction displayed");await click("إلغاء",document.querySelector('[role="dialog"]'));
    await route(`/warehouses/${q.created.id}`,q.created.name);await click("تعطيل المخزن");await click("تأكيد تغيير الحالة",document.querySelector('[role="dialog"]'));await wait(()=>!document.querySelector('[role="dialog"]')&&document.body.textContent.includes("تفعيل المخزن"),"empty Warehouse deactivate");
    const destination=await window.warehouse.warehouses.branches.create({code:"UI_DEST",name:"فرع الوجهة"});q.destination=destination;
    await click("نقل تبعية الفرع");dialog=document.querySelector('[role="dialog"]');await wait(()=>Array.from(dialog.querySelectorAll("option")).some(node=>node.value===destination.id),"reassignment candidates");await fill('[name="branchId"]',destination.id,dialog);await click("تأكيد نقل التبعية",dialog);await wait(()=>!document.querySelector('[role="dialog"]')&&document.querySelector(".warehouse-metadata")?.textContent.includes("فرع الوجهة"),"reassignment");check(true,"Authorized branch reassignment through UI");
    await route(`/warehouses/${q.w.id}/locations`,"مواقع التخزين");
  }],
  ["locations",async function(){
    const q=window.__qa,{wait,check,click,fill,submit}=q;
    await wait(()=>document.querySelector('[data-tree-select]'),"root locations");check(!document.querySelector(`[data-tree-select="${q.child.id}"]`),"Hierarchy starts lazy and collapsed");
    const expander=Array.from(document.querySelectorAll(".tree-expander")).find(node=>node.getAttribute("aria-label").includes(q.root.name));expander.click();await wait(()=>document.querySelector(`[data-tree-select="${q.child.id}"]`),"expand root");check(true,"Nested hierarchy expands");
    document.querySelector(`[data-tree-select="${q.child.id}"]`).click();await wait(()=>document.querySelector('.location-details h3')?.textContent===q.child.name,"select nested row before collapse");
    expander.click();await wait(()=>!document.querySelector(`[data-tree-select="${q.child.id}"]`),"collapse root");check(true,"Hierarchy collapses");
    check(Array.from(document.querySelectorAll('[data-tree-select]')).some(node=>node.tabIndex===0),"Tree stays keyboard-reachable when selected child is collapsed");
    const rootControl=document.querySelector(`[data-tree-select="${q.root.id}"]`);rootControl.focus();rootControl.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowLeft",bubbles:true,cancelable:true}));await wait(()=>document.querySelector(`[data-tree-select="${q.child.id}"]`),"keyboard expand");rootControl.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowRight",bubbles:true,cancelable:true}));await wait(()=>!document.querySelector(`[data-tree-select="${q.child.id}"]`),"keyboard collapse");check(true,"Hierarchy supports keyboard expansion and collapse");
    await fill('.search-field input',"BIN");await wait(()=>q.find(`إظهار «${q.child.name}» في الشجرة`),"location search");await click(`إظهار «${q.child.name}» في الشجرة`);await wait(()=>document.querySelector('.location-details h3')?.textContent===q.child.name,"search reveal");check(document.querySelector('[aria-label="مسار الموقع"]').textContent.includes(q.root.name),"Search reveals ancestors and breadcrumbs");
    check(document.querySelector('.location-details').textContent.includes("لا يشمل المواقع الفرعية"),"Exact-location counting notice");
    await fill('.search-field input',"DEEP_11");await wait(()=>q.find("إظهار «مستوى 11» في الشجرة"),"deep search");await click("إظهار «مستوى 11» في الشجرة");await wait(()=>document.querySelector('.location-details h3')?.textContent==="مستوى 11","deep reveal");check(Number(document.querySelector(`[role="treeitem"][data-tree-select="${q.deep}"]`).getAttribute("aria-level"))>10,"Deep hierarchy reveals ancestor chain iteratively");
    document.querySelector(`[data-tree-select="${q.child.id}"]`).click();await wait(()=>document.querySelector('.location-details h3')?.textContent===q.child.name,"restore child");
    await click("نقل الموقع داخل المخزن");let dialog=document.querySelector('[role="dialog"]');await wait(()=>dialog.querySelector(".parent-options"),"parent picker");check(!dialog.querySelector('input[name="parentId"]'),"Parent selector exposes no raw ID field");
    const self=Array.from(dialog.querySelectorAll('.parent-options button')).find(node=>node.textContent.includes(q.child.name));check(self.disabled,"Parent picker rejects self/cyclic parent");await click("اختيار جذر المخزن",dialog);await click("حفظ",dialog);await wait(()=>!document.querySelector('[role="dialog"]'),"reparent");await wait(()=>document.querySelector('.location-details [aria-label="مسار الموقع"]')?.textContent.trim()===q.child.name,"updated path");check(true,"Reparent updates path and keeps identity");
    await click("إضافة موقع جذري");dialog=document.querySelector('[role="dialog"]');await fill('[name="code"]',"UI_ROOT",dialog);await fill('[name="name"]',"موقع الواجهة",dialog);await submit(dialog);await wait(()=>!document.querySelector('[role="dialog"]')&&document.querySelector('[role="tree"]')?.textContent.includes("موقع الواجهة"),"root create");check(true,"Location creation form");
    const newRoot=(await window.warehouse.warehouses.locations.list({warehouseId:q.w.id,search:"UI_ROOT"})).items[0];document.querySelector(`[data-tree-select="${newRoot.id}"]`).click();await wait(()=>document.querySelector('.location-details h3')?.textContent===newRoot.name,"created root details");await click("إضافة موقع فرعي");dialog=document.querySelector('[role="dialog"]');await fill('[name="code"]',"UI_CHILD",dialog);await fill('[name="name"]',"موقع فرعي",dialog);await submit(dialog);await wait(()=>!document.querySelector('[role="dialog"]'),"child creation");const newChild=(await window.warehouse.warehouses.locations.list({warehouseId:q.w.id,search:"UI_CHILD"})).items[0];check(newChild.parentId===newRoot.id,"Create-child form keeps selected parent");
    await fill('.search-field input',"UI_CHILD");await wait(()=>q.find("إظهار «موقع فرعي» في الشجرة"),"new child search");await click("إظهار «موقع فرعي» في الشجرة");await wait(()=>document.querySelector('.location-details h3')?.textContent===newChild.name,"new child details");await click("تعديل الموقع");dialog=document.querySelector('[role="dialog"]');await fill('[name="name"]',"موقع تنظيمي معدل",dialog);dialog.querySelector('input[type="checkbox"]').click();await submit(dialog);await wait(()=>!document.querySelector('[role="dialog"]')&&document.querySelector('.location-details').textContent.includes("موقع تنظيمي"),"stockability edit");check(true,"Metadata and stockability update through UI");
    await click("تعطيل الموقع");await click("تأكيد تغيير الحالة",document.querySelector('[role="dialog"]'));await wait(()=>!document.querySelector('[role="dialog"]')&&q.find("تفعيل الموقع"),"location deactivation");await click("تفعيل الموقع");await click("تأكيد تغيير الحالة",document.querySelector('[role="dialog"]'));await wait(()=>!document.querySelector('[role="dialog"]')&&q.find("تعطيل الموقع"),"location activation");check(true,"Location lifecycle confirmations");
    const defaultDetails=await window.warehouse.warehouses.warehouses.get({id:q.w.id});document.querySelector(`[data-tree-select="${defaultDetails.defaultLocation.id}"]`).click();await wait(()=>document.querySelector('.location-details h3')?.textContent===defaultDetails.defaultLocation.name,"default details");
    check(q.find("نقل الموقع داخل المخزن").disabled&&q.find("تعطيل الموقع").disabled,"Protected default movement and status actions disabled");await click("تعديل الموقع");dialog=document.querySelector('[role="dialog"]');check(dialog.querySelector('input[type="checkbox"]').disabled,"Default stockability protected");await click("إلغاء",dialog);
    check(document.documentElement.scrollWidth<=innerWidth,"Explorer has no horizontal page overflow at 1440px");
  }],
  ["inventory",async function(){
    const q=window.__qa,{wait,check,click,confirmStock,fill,route}=q,api=window.warehouse;
    await route("/inventory/operations","عمليات المخزون");await wait(()=>document.querySelectorAll('.inventory-entry select')[1].options.length>1,"eligible locations");
    const selects=()=>document.querySelectorAll('.inventory-entry select');
    check(Array.from(selects()[1].options).some(node=>node.textContent.includes(q.w.name)&&node.textContent.includes(q.root.name)),"Inventory labels show Warehouse and full path");
    const org=await api.warehouses.locations.create({warehouseId:q.w.id,code:"ORG",name:"تنظيمي فقط",locationType:"shelf",isStockable:false});
    await click("تحديث المواقع والمستندات");await wait(()=>!document.querySelector('fieldset').disabled,"refresh locations");check(!Array.from(selects()[1].options).some(node=>node.value===org.id),"Organizational location excluded from new stock operations");
    await fill('select',"receipt",document.querySelector('.inventory-entry label'));
    await fill('select',q.root.id,document.querySelectorAll('.inventory-entry label')[1]);await fill('select',q.item,document.querySelectorAll('.inventory-entry label')[2]);await fill('input',"10",document.querySelectorAll('.inventory-entry label')[3]);await click("إضافة سطر");await click("حفظ مسودة");await wait(()=>document.querySelectorAll('.inventory-documents tbody tr button').length>0,"receipt draft");
    const postDraft=async type=>{
      const row=()=>q.operationRows().find(entry=>entry.cells[1]?.textContent===type);
      await q.waitForAction("اعتماد",row);
      const id=row().cells[0].textContent;
      await confirmStock("اعتماد",row());
      await wait(()=>q.operationRow(id)?.cells[2].textContent==="معتمد",type);
    };
    await postDraft("استلام");check(true,"Receipt posting through existing Inventory UI");
    await fill('select',"issue",document.querySelector('.inventory-entry label'));await fill('input',"2",document.querySelectorAll('.inventory-entry label')[3]);await click("إضافة سطر");await click("حفظ مسودة");await postDraft("صرف");check(true,"Issue posting through Inventory UI");
    await fill('select',"transfer",document.querySelector('.inventory-entry label'));await fill('select',q.child.id,document.querySelectorAll('.inventory-entry label')[2]);await fill('select',q.item,document.querySelectorAll('.inventory-entry label')[3]);await fill('input',"3",document.querySelectorAll('.inventory-entry label')[4]);await click("إضافة سطر");await click("حفظ مسودة");await postDraft("تحويل");check(true,"Transfer source/destination remain functional");
    const decimal=(await api.catalog.products.create({name:"صنف عشري",sku:"UI_DECIMAL",productType:"simple",categoryId:q.product.categoryId,baseUnitId:q.product.baseUnitId,allowDecimalQuantity:true})).product;
    const decimalItem=(await api.inventory.execute({op:"items"})).rows.find(value=>value.id==="p:"+decimal.id).id;
    q.decimalItem=decimalItem;
    const decimalReceipt=await api.inventory.execute({op:"draft",kind:"receipt",lines:[{item:decimalItem,location:q.child.id,quantity:"1.125"}]});
    await api.inventory.execute({op:"post",document:decimalReceipt.id,version:1,command:"decimal-ui-precision"});await click("الأرصدة");
    await wait(()=>Array.from(document.querySelectorAll('fieldset > table tr')).some(value=>value.textContent.includes("UI_DECIMAL")&&value.textContent.includes("1.125")),"three-decimal quantity display");check(true,"Inventory displays exact three-decimal balances");
    q.unavailable=await api.warehouses.locations.create({warehouseId:q.w.id,code:"OLD",name:"موقع مسودة قديم",locationType:"bin"});
    q.historicalDraft=await api.inventory.execute({op:"draft",kind:"receipt",lines:[{item:q.item,location:q.unavailable.id,quantity:"1"}]});
  }],
  ["unavailable-draft-and-count",async function(){
    const q=window.__qa,{wait,check,click,confirmStock,fill}=q,api=window.warehouse;
    await click("تحديث المواقع والمستندات");await wait(()=>!document.querySelector('fieldset').disabled,"historical refresh");
    const draft=()=>q.operationRow(q.historicalDraft.id);await q.waitForAction("تعديل",draft);await click("تعديل",draft());await wait(()=>document.querySelector('.inventory-lines').textContent.includes("موقع مسودة قديم"),"draft historical label");
    check(document.querySelectorAll('.inventory-entry select')[1].value===q.unavailable.id,"Existing draft preserves unavailable selected location ID");check(document.querySelector('.inventory-lines').textContent.includes("غير متاح لعملية جديدة"),"Unavailable draft shows actual Warehouse/path");
    await click("حفظ التعديل");await wait(()=>document.querySelector('.inventory-feedback')?.textContent.includes("غير نشط"),"unavailable edit error");check(true,"Unavailable draft edit fails with actionable feedback");
    await confirmStock("اعتماد",draft());await wait(()=>document.querySelector('.inventory-feedback')?.textContent.includes("غير نشط"),"unavailable post error");check(draft().cells[2].textContent==="مسودة","Rejected posting leaves original draft intact");
    await click("إغلاق تعديل المسودة");await confirmStock("إلغاء",draft());await wait(()=>draft()?.cells[2].textContent==="ملغى","cancel unavailable draft");await click("تفاصيل",draft());await wait(()=>document.querySelector('fieldset > table')?.textContent.includes("موقع مسودة قديم"),"historical label");check(document.querySelector('fieldset > table').textContent.includes("غير متاح لعملية جديدة"),"Unavailable historical locations retain names and paths");
    await fill('select',"count",document.querySelector('.inventory-entry label'));await fill('select',q.root.id,document.querySelectorAll('.inventory-entry label')[1]);check(document.querySelector('.inventory-page').textContent.includes("لا يشمل المواقع الفرعية"),"Inventory count explains exact-location scope");
    const count=()=>q.operationRows().find(row=>row.cells[1]?.textContent.startsWith("جرد"));
    await click("بدء الجرد وقفل الموقع");await q.waitForAction("تعديل",count);await click("تعديل",count());
    await wait(()=>q.find("إغلاق تعديل المسودة") && !document.querySelector('fieldset').disabled,"count editor ready");check(document.querySelectorAll('.inventory-entry select')[1].disabled,"Count edit preserves locked exact location");
    await fill('input',"6",document.querySelectorAll('.inventory-entry label')[3]);await click("إضافة سطر");await click("حفظ التعديل");
    await wait(()=>!q.find("إغلاق تعديل المسودة") && !document.querySelector('fieldset').disabled,"save count actuals");
    await q.waitForAction("مراجعة",count);await click("مراجعة",count());await wait(()=>count()?.cells[2].textContent==="قيد المراجعة","review count");
    await q.waitForAction("اعتماد",count);await confirmStock("اعتماد",count());await wait(()=>count()?.cells[2].textContent==="معتمد","post count");check(true,"Count start/edit/review/post through UI");
    const issue=Array.from(document.querySelectorAll('.inventory-documents tbody tr')).find(node=>node.textContent.includes("صرف"));await confirmStock("عكس المستند",issue);await wait(()=>Array.from(document.querySelectorAll('.inventory-documents tbody tr')).some(node=>node.textContent.includes("عكس")&&!node.textContent.includes("عكس المستند")),"reversal");check(true,"Posted issue reversal through UI");
    check(!(await api.inventory.execute({op:"reconcile"})).rows.length,"Ledger/balance reconciliation after UI workflows");
  }],
  ["typed-stock-operations",async function(){
    const q=window.__qa,{wait,check,click,confirmStock,fill,route}=q,api=window.warehouse;
    const location=(await api.warehouses.locations.create({warehouseId:q.w.id,code:"STAGE4_BIN",name:"موقع تسوية وجرد",locationType:"bin"})).id;
    const packUnit=(await api.catalog.units.create({name:"عبوة اختبار",symbol:"pack",dimension:"count"})).id;
    const packaging=await api.catalog.packaging.add({ownerType:"product",ownerId:q.product.id,unitId:packUnit,conversionFactor:"4"});
    await route("/inventory/operations","عمليات المخزون");
    await click("تحديث المواقع والمستندات");
    const field=index=>document.querySelectorAll(".inventory-entry label")[index];
    await wait(()=>field(1)?.querySelector("select").querySelector(`option[value="${location}"]`),"adjustment location");
    await fill("select","adjustment",field(0));
    await fill("select",location,field(1));
    await fill("select",q.item,field(2));
    await wait(()=>field(4).querySelector("select").querySelector(`option[value="${packaging.id}"]`),"catalog packaging");
    await fill("select",packaging.id,field(4));
    await fill("input","2",field(3));
    await wait(()=>document.querySelector(".inventory-entry output")?.textContent.includes("8.000"),"exact packaging preview");
    check(true,"Packaged quantity preview uses the Catalog conversion");
    await fill("input","تسوية زيادة تجريبية",field(6));
    await click("إضافة سطر");
    await click("حفظ مسودة");
    const rows=()=>Array.from(document.querySelectorAll(".inventory-documents tbody tr"));
    const documentRow=id=>rows().find(row=>row.cells[0].textContent===id&&row.cells[1].textContent.includes("تسوية"));
    const countRow=id=>rows().find(row=>row.cells[0].textContent===id&&row.cells[1].textContent.startsWith("جرد"));
    const adjustment=(await api.inventory.listDocuments({type:"ADJUSTMENT",status:"DRAFT",limit:1})).items[0];
    await wait(()=>documentRow(adjustment.id),"increase draft");
    await confirmStock("اعتماد",documentRow(adjustment.id));
    await wait(()=>documentRow(adjustment.id)?.cells[2].textContent==="معتمد","increase posted");
    await click("تفاصيل",documentRow(adjustment.id));
    await wait(()=>document.querySelector(".inventory-historical-detail")?.textContent.includes("8.000"),"persisted package conversion");
    check(document.querySelector(".inventory-page").textContent.includes("تسوية زيادة تجريبية"),"Posted adjustment shows its audit-backed reason");
    const request={document:adjustment.id,version:adjustment.version,command:`post:${adjustment.id}:${adjustment.version}`};
    check((await api.inventory.execute({op:"post",...request})).id===adjustment.id&&
      (await api.inventory.getStockBalance({itemId:q.item,locationId:location})).onHand==="8.000","Real IPC replays a named UI post through the legacy bridge");
    await api.catalog.packaging.update({id:packaging.id,unitId:packUnit,conversionFactor:"6"});
    await click("تحديث المواقع والمستندات");
    await wait(()=>document.querySelector(".inventory-historical-detail")?.textContent.includes("4/1"),"historical conversion after Catalog edit");
    check(document.querySelector(".inventory-historical-detail").textContent.includes("8.000"),"Posted detail retains the historical conversion after Catalog changes");

    await fill("select","",field(4));
    await fill("input","1",field(3));
    await fill("select","DECREASE",field(5));
    await fill("input","تسوية نقص تجريبية",field(6));
    await click("إضافة سطر");await click("حفظ مسودة");
    const decrease=(await api.inventory.listDocuments({type:"ADJUSTMENT",status:"DRAFT",limit:1})).items[0];
    await wait(()=>documentRow(decrease.id),"decrease draft");
    await confirmStock("اعتماد",documentRow(decrease.id));
    await wait(()=>documentRow(decrease.id)?.cells[2].textContent==="معتمد","decrease posted");
    check((await api.inventory.getStockBalance({itemId:q.item,locationId:location})).onHand==="7.000","Positive and negative adjustments change stock exactly");
    await fill("select","count",field(0));
    await click("بدء الجرد وقفل الموقع");
    const count=(await api.inventory.listCountSessions({status:"DRAFT",limit:1})).items[0];
    await wait(()=>countRow(count.id),"new count");
    await click("بدء الجرد وقفل الموقع");
    await wait(()=>document.querySelector(".inventory-feedback")?.textContent.includes("يوجد جرد مفتوح"),"count lock conflict");
    check(true,"Overlapping exact-location counts show Arabic conflict feedback");
    await click("تعديل",countRow(count.id));
    await fill("input","0",field(3));await click("إضافة سطر");await click("حفظ التعديل");
    await q.waitForAction("مراجعة",()=>countRow(count.id));
    await click("مراجعة",countRow(count.id));
    await wait(()=>document.querySelector(".inventory-page").textContent.includes("-7.000"),"reviewed variance");
    check((await api.inventory.getCountSession({session:count.id})).lines[0].actual.quantity==="0","Explicit zero is recorded and the negative variance is displayed");
    await q.waitForAction("اعتماد",()=>countRow(count.id));
    await confirmStock("اعتماد",countRow(count.id));
    await wait(()=>q.find("مستند التسوية الناتج"),"generated adjustment link");
    await click("مستند التسوية الناتج");
    await wait(()=>q.find("جلسة الجرد الأصلية"),"generated document and originating count");
    check(Boolean(documentRow(count.id)),"Count details link to the generated adjustment");
    await confirmStock("عكس المستند",documentRow(count.id));
    await wait(()=>q.find("المستند التعويضي"),"compensation link");
    await click("المستند التعويضي");
    await wait(()=>q.find("المستند الأصلي"),"original document link");
    check((await api.inventory.getCountSession({session:count.id})).adjustmentStatus==="REVERSED"&&
      (await api.inventory.getCountSession({session:count.id})).status==="POSTED","Count-generated adjustment reverses while the count remains posted");
    const compensation=(await api.inventory.getDocument({document:count.id})).compensationDocumentId;
    check(!q.find("عكس المستند",documentRow(compensation)),"Compensation actions prevent reversal of reversal");
    await click("المستند الأصلي");
    await wait(()=>q.find("جلسة الجرد الأصلية"),"original via compensation");
    check(true,"Compensation details link back to the original document");

    const emptyLocation=(await api.warehouses.locations.create({warehouseId:q.w.id,code:"STAGE4_EMPTY",name:"موقع جرد بلا فروق",locationType:"bin"})).id;
    await click("تحديث المواقع والمستندات");
    await wait(()=>field(1).querySelector("select").querySelector(`option[value="${emptyLocation}"]`),"empty count location");
    await fill("select",emptyLocation,field(1));
    await click("بدء الجرد وقفل الموقع");
    const empty=(await api.inventory.listCountSessions({status:"DRAFT",limit:1})).items[0];
    await wait(()=>countRow(empty.id),"empty count row");
    await click("مراجعة",countRow(empty.id));
    await q.waitForAction("اعتماد",()=>countRow(empty.id));
    await confirmStock("اعتماد",countRow(empty.id));
    await wait(()=>document.querySelector(".inventory-page").textContent.includes("اكتمل الجرد دون تغيير كميات المخزون"),"zero variance completion");
    check((await api.inventory.getDocument({document:empty.id})).movements.length===0,"Zero-variance count posts an empty adjustment");
    await click("بدء الجرد وقفل الموقع");
    const cancelled=(await api.inventory.listCountSessions({status:"DRAFT",limit:1})).items[0];
    await wait(()=>countRow(cancelled.id),"cancellable count");
    await confirmStock("إلغاء",countRow(cancelled.id));
    check((await api.inventory.getCountSession({session:cancelled.id})).status==="CANCELLED","Count cancellation updates its status and releases the location");
    check(!(await api.inventory.execute({op:"reconcile"})).rows.length,"Typed-operation desktop workflows reconcile balances against the ledger");
    await route("/inventory/history?"+new URLSearchParams({item:q.item,location}),"سجل حركات المخزون");
    await wait(()=>q.find(decrease.id),"source document link in movement history");
    await click(decrease.id);
    await wait(()=>document.querySelector(".inventory-page").textContent.includes("تسوية نقص تجريبية"),"linked source document");
    check(getComputedStyle(document.querySelector(".inventory-page")).direction==="rtl","Movement history navigates to the source document in RTL");
  }],
  ["inventory-reports",async function(){
    const q=window.__qa,{wait,check,click,route}=q;
    const scope=new URLSearchParams({item:q.decimalItem,location:q.child.id});
    const report=()=>document.querySelector(".inventory-report");
    await route(`/inventory?${scope}`,"نظرة عامة على المخزون");
    const exactMetrics = () => Array.from(report()?.querySelectorAll(".inventory-metrics .inventory-quantity") ?? []);
    await wait(()=>exactMetrics().length===2,"exact on-hand and available quantities");
    check(exactMetrics().every(cell=>cell.textContent==="1.125"),"Scoped overview uses the current ledger-backed quantities");
    await click("عرض الأرصدة");
    await wait(()=>report()?.querySelector("tbody")?.textContent.includes("1.125"),"exact location balance");
    check(report().querySelector("tbody").textContent.includes("UI_DECIMAL"),"Exact balance includes Catalog labels");
    await click("صنف عشري",report().querySelector("tbody"));
    await wait(()=>report()?.querySelector(".inventory-metrics .inventory-quantity")?.textContent==="1.125","stock item total");
    await route(`/inventory/warehouses?warehouse=${encodeURIComponent(q.w.id)}`,"المخزون حسب المخزن");
    await wait(()=>report()?.querySelectorAll("table").length===2,"warehouse totals and location balances");
    check(report().querySelector("tbody").textContent.includes("UI_DECIMAL"),"Warehouse report displays the posted item");
    check(report().querySelector("tbody").textContent.includes(q.product.name), "Warehouse report renders the full long product name");
    await route(`/inventory/history?${scope}`,"سجل حركات المخزون");
    await wait(()=>report()?.querySelector("tbody .inventory-quantity")?.textContent==="+1.125","signed movement history");
    await route(`/inventory/consistency?${scope}`,"التحقق من اتساق الرصيد");
    await click("تحقق من الاتساق");
    await wait(()=>report()?.querySelector(".notice-success"),"matching balance consistency");
    check(true,"All six Inventory query methods work through the rendered reports and real Preload");
  }],
  ["inventory-live-history", async function() {
    const { check, click, route, wait, decimalItem, child, root } = window.__qa;
    const api = window.warehouse.inventory;
    async function post(kind, location, command) {
      const draft = await api.execute({ op: "draft", kind, lines: [{ item: decimalItem, location, quantity: "0.001" }] });
      await api.execute({ op: "post", document: draft.id, version: 1, command });
    }
    const historyUrl = locationId => "/inventory/history?" + new URLSearchParams({ item: decimalItem, location: locationId });
    const ids = () => Array.from(document.querySelectorAll(".inventory-report tbody tr"), row => row.cells[0].textContent);
    await post("receipt", root.id, "qa-zero-receipt");
    await post("issue", root.id, "qa-zero-issue");
    const overview = location => "/inventory?" + new URLSearchParams({ item: decimalItem, location });
    await route(overview(root.id), "نظرة عامة على المخزون");
    const quantities = () => Array.from(document.querySelectorAll(".inventory-metrics .inventory-quantity"), node => node.textContent);
    await wait(() => quantities().join() === "0.000,0.000", "persisted zero");
    await route(overview(window.__qa.unavailable.id), "نظرة عامة على المخزون");
    await wait(() => document.querySelectorAll(".inventory-metrics dd")[0]?.textContent.includes("لا يوجد رصيد"), "missing balance");
    check(true, "Overview distinguishes a persisted zero from a missing balance at an inactive stockable location");

    for (let i = 0; i < 51; i++) await post("receipt", child.id, "qa-history-" + i);
    const expected = (await api.getInventoryHistory({ itemId: decimalItem, locationId: child.id, limit: 200 })).movements.map(row => row.movementId);
    const start = performance.now();
    await route(historyUrl(child.id), "سجل حركات المخزون");
    await wait(() => ids().length === 50, "50 rendered rows");
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    window.__qa.historyPaintMs = Math.round(performance.now() - start);
    check(ids().join() === expected.slice(0, 50).join(), "History renders the first 50 movements in exact descending order");
    await post("receipt", child.id, "qa-history-live-insert");
    await click("التالي");
    await wait(() => ids().length === 2, "older history page");
    check(ids().join() === expected.slice(50).join(), "A concurrent newer posting does not duplicate or skip older movements");
    await click("السابق");
    await wait(() => ids().length === 50 && ids()[0] !== expected[0], "refreshed first page");
    check(ids().slice(1).join() === expected.slice(0, 49).join(), "Returning to page one includes the newer movement");
    location.hash = historyUrl(root.id);
    await wait(() => ids().length === 2, "changed history location");
    check(document.querySelector(".pagination button").disabled &&
      document.querySelector(".inventory-report tbody .inventory-quantity").textContent === "-0.001",
      "Changing the location resets the cursor and renders the signed issue");
    await route(historyUrl(child.id), "سجل حركات المخزون");
    await wait(() => ids().length === 50, "history for layout checks");
  }],
  ["inventory-discrepancy", async function() {
    const { check, click, route, wait, decimalItem, root } = window.__qa;
    const scope = { itemId: decimalItem, locationId: root.id };
    const inventory = window.warehouse.inventory;
    const history = await inventory.getInventoryHistory(scope);
    await route("/inventory/consistency?" + new URLSearchParams({ item: decimalItem, location: root.id }),
      "التحقق من اتساق الرصيد");
    await click("تحقق من الاتساق");
    await wait(() => document.querySelector(".inventory-report .notice-error")?.textContent.includes("يوجد اختلاف"),
      "deliberately inconsistent balance");
    const values = Array.from(document.querySelectorAll(".inventory-report .inventory-quantity"), node => node.textContent);
    check(values.join() === "9223372036854775.807,0.000", "Consistency report displays the exact 64-bit balance and ledger total");
    check((await inventory.getStockBalance(scope)).onHand === values[0] &&
      JSON.stringify(await inventory.getInventoryHistory(scope)) === JSON.stringify(history),
      "Consistency report leaves the stored balance and history untouched");
  }],
  ["permissions-and-routes",async function(){
    const q=window.__qa,{wait,check,click,fill,submit,route}=q;
    for(const [target,title] of [["/","مرحبًا بك في نظام إدارة المخازن"],["/products","الأصناف"],["/categories","التصنيفات"],["/units","وحدات القياس"],["/brands","العلامات التجارية"],["/variants","متغيرات الأصناف"],["/packaging","وحدات التعبئة"],["/barcodes","الباركود"]]){
      location.hash=target;await wait(()=>document.querySelector('.page-content h2')?.textContent.includes(title),"existing route "+target);check(true,"Existing route "+target);
    }
    await route("/products/new","إضافة صنف جديد");check(true,"Existing product creation route");await route(`/products/${q.product.id}/edit`,"تعديل الصنف");check(true,"Existing product edit route");await route(`/products/${q.product.id}`,q.product.name);check(true,"Existing product details route");
    await route("/branches","الفروع");await click("إضافة فرع");let stale=document.querySelector('[role="dialog"]');await fill('[name="code"]',"DENIED",stale);await fill('[name="name"]',"إجراء مرفوض",stale);
    await window.warehouse.identity.login({name:"ui-clerk",password:"test-password-456",setup:false});await submit(stale);await wait(()=>!document.querySelector('[role="dialog"]')&&document.querySelector('.notice-error')?.textContent.includes("لا تملك صلاحية"),"backend permission denial");check(!q.find("إضافة فرع"),"Backend denial refreshes stale UI capabilities");
    await click("تبديل المستخدم");await wait(()=>document.querySelector('.login-card button:not(:disabled)'),"login after denial");await fill('[name="name"]',"ui-admin");await fill('[name="password"]',"test-password-123");await submit(document.querySelector('.login-card form'));await wait(()=>document.querySelector('.side-nav'),"admin re-login");
    await route(`/warehouses/${q.w.id}/locations`,"مواقع التخزين");await click("تبديل المستخدم");await wait(()=>document.querySelector('.login-card button:not(:disabled)'),"switch clears UI");check(!document.querySelector('.warehouse-page'),"Privileged screens unmount before account switch");
    await fill('[name="name"]',"ui-clerk");await fill('[name="password"]',"test-password-456");await submit(document.querySelector('.login-card form'));await wait(()=>document.querySelector('.side-nav'),"clerk login");
    await route("/branches","الفروع");check(!q.find("إضافة فرع")&&!q.find("تعديل")&&!q.find("تعطيل"),"Clerk sees read-only Branch screen");
    await route(`/warehouses/${q.w.id}`,q.w.name);check(!q.find("تعديل المخزن")&&!q.find("نقل تبعية الفرع")&&!q.find("تعطيل المخزن"),"Clerk sensitive Warehouse controls revoked");
    await route(`/warehouses/${q.w.id}/locations`,"مواقع التخزين");check(!q.find("إضافة موقع جذري"),"Clerk cannot create locations after switching");
    await route("/inventory/operations","عمليات المخزون");
    await wait(()=>document.querySelector(".inventory-documents tbody tr"),"clerk stock history");
    check(!q.find("اعتماد")&&!q.find("عكس المستند")&&!Array.from(document.querySelector(".inventory-entry select").options).some(option=>option.value==="count"),
      "Clerk can draft but sees no post, reverse, or count controls");
  }],
];
const largeCountSteps = [
  steps[0],
  ["large-count-seed", async function () {
    const q = window.__qa;
    const api = window.warehouse;
    const location = (await api.warehouses.locations.create({
      warehouseId: q.w.id, code: "LARGE_COUNT", name: "موقع الجرد الكبير", locationType: "bin",
    })).id;
    const lines = [];
    for (let index = 0; index < 1001; index++) {
      const sku = "LARGE-" + String(index).padStart(4, "0");
      const { product } = await api.catalog.products.create({
        name: sku, sku, productType: "simple", categoryId: q.product.categoryId,
        baseUnitId: q.product.baseUnitId, allowDecimalQuantity: false,
      });
      lines.push({ item: "p:" + product.id, location, quantity: "1" });
    }
    for (let offset = 0; offset < lines.length; offset += 1000) {
      const { id } = await api.inventory.createDraft({ type: "RECEIPT", lines: lines.slice(offset, offset + 1000) });
      await api.inventory.postDocument({ document: id, version: 1, command: "large-count-fixture:" + id });
    }
    q.largeCount = { location, lines };
  }],
  ["large-count-workflow", async function () {
    const q = window.__qa;
    const { wait, check, click, route, confirmStock } = q;
    const api = window.warehouse;
    const { location, lines } = q.largeCount;
    const measurements = { batchIpcMs: [], maxRendererLongTaskMs: 0 };
    const observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        measurements.maxRendererLongTaskMs = Math.max(measurements.maxRendererLongTaskMs, entry.duration);
      }
    });
    observer.observe({ type: "longtask" });
    const start = performance.now();
    const { id: session } = await api.inventory.startCountSession({ location });
    measurements.startIpcMs = performance.now() - start;
    const change = ({ item, quantity }) => ({ item, quantity });
    let version = 1;
    for (let offset = 0; offset < 1000; offset += 250) {
      const before = performance.now();
      ({ version } = await api.inventory.saveCountActualsBatch({ session, version,
        changes: lines.slice(offset, offset + 250).map(change),
      }));
      measurements.batchIpcMs.push(performance.now() - before);
    }
    await api.catalog.products.deactivate({ id: lines[0].item.slice(2) }).then(
      () => { throw new Error("Expected a Catalog usage conflict"); },
      error => check(error.message.includes("جرد مفتوح"), "Catalog conflict is actionable in Arabic"),
    );
    const beforeDetail = performance.now();
    const partial = await api.inventory.getCountSession({ session });
    measurements.detailIpcMs = performance.now() - beforeDetail;
    check(partial.lines.length === 1001 && partial.lines.filter(line => line.actual === null).length === 1,
      "Real IPC batches persist 1,000 actuals in the 1,001-item session");
    await route("/inventory/operations", "عمليات المخزون");
    const row = () => q.operationRow(session);
    await q.waitForAction("مراجعة", row);
    await click("مراجعة", row());
    await wait(() => document.querySelector(".inventory-feedback")?.textContent.includes("لكل صنف متوقع"), "incomplete-count error");
    check(true, "Incomplete large review shows Arabic feedback");
    const beforePaint = performance.now();
    await click("تعديل", row());
    await wait(() => document.querySelectorAll(".inventory-page .table-wrap tbody tr").length >= 1001, "large count editor rows");
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    measurements.editorOpenAndPaintMs = performance.now() - beforePaint;
    const lastRow = () => Array.from(document.querySelectorAll(".inventory-page .table-wrap tbody tr"))
      .find(entry => entry.cells[0]?.textContent.includes("LARGE-1000"));
    await click("تسجيل الفعلي", lastRow());
    const quantity = () => Array.from(document.querySelectorAll(".inventory-entry input"))
      .find(input => input.labels[0]?.textContent.startsWith("الكمية بالوحدة الأساسية"));
    q.setControl(quantity(), "1");
    await wait(() => document.querySelector(".inventory-entry output bdi")?.textContent === "1.000", "initial quantity preview");
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const samples = [];
    for (const value of ["0", "1", "0", "1", "0", "1", "0"]) {
      const beforeInput = performance.now();
      q.setControl(quantity(), value);
      await wait(() => document.querySelector(".inventory-entry output bdi")?.textContent === value + ".000", "quantity preview");
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      samples.push(performance.now() - beforeInput);
    }
    measurements.quantityInputAndPaintMedianMs = samples.sort((a,b)=>a-b)[Math.floor(samples.length / 2)];
    await click("إضافة سطر");
    check(lastRow().cells[2].textContent === "0", "Editor displays explicit zero as an actual");
    ({ version } = await api.inventory.saveCountActualsBatch({ session, version, changes: [change(lines[0])] }));
    await click("حفظ التعديل");
    await wait(() => q.find("تحميل النسخة الحالية من المسودة")?.matches(":enabled"), "stale version in count editor");
    check(lastRow().cells[2].textContent === "0", "Stale batch leaves the unsaved quantity in the editor");
    await click("تحميل النسخة الحالية من المسودة");
    await wait(() => q.find("حفظ التعديل")?.matches(":enabled"), "reloaded editor");
    await click("حفظ التعديل");
    await wait(() => !q.find("إغلاق تعديل المسودة") && !document.querySelector(".inventory-page fieldset").disabled, "save remaining quantity");
    await q.waitForAction("مراجعة", row);
    const beforeReview = performance.now();
    await click("مراجعة", row());
    await wait(() => row()?.textContent.includes("قيد المراجعة"), "large count reviewed");
    measurements.reviewAndRenderMs = performance.now() - beforeReview;
    const beforePost = performance.now();
    await confirmStock("اعتماد", row());
    await wait(() => row()?.textContent.includes("معتمد"), "large count posted");
    measurements.confirmAndPostMs = performance.now() - beforePost;
    const complete = await api.inventory.getCountSession({ session });
    check(complete.status === "POSTED" && complete.version === version + 3 && complete.adjustmentDocumentId === session &&
      complete.lines.length === 1001 && complete.lines.find(line => line.item === lines.at(-1).item)?.reviewedThousandths === "0",
    "The large count posts once with all reviewed quantities");
    check((await api.inventory.execute({ op: "reconcile" })).rows.length === 0, "Large-count desktop ledger reconciles");
    observer.disconnect();
    q.largeCountMeasurements = measurements;
  }],
];
app.once("browser-window-created",(_event,win)=>{
  win.webContents.once("did-finish-load",async()=>{
    try {
      const largeCount = process.env.WMS_QA_LARGE_COUNT === "1";
      for(const [name,step] of largeCount ? largeCountSteps : steps){
        const delay = name === "large-count-workflow" ? monitorEventLoopDelay({ resolution: 10 }) : null;
        delay?.enable();
        await win.webContents.executeJavaScript(`(${step.toString()})()`);
        if (delay) {
          delay.disable();
          console.log("Large count desktop measurements", JSON.stringify({
            ...await win.webContents.executeJavaScript("window.__qa.largeCountMeasurements"),
            mainEventLoopP99Ms: delay.percentile(99) / 1e6,
            mainEventLoopMaxMs: delay.max / 1e6,
          }));
        }
        console.log("Warehouse UI step passed",name);
        if(["branches","locations"].includes(name))fs.writeFileSync(path.resolve("out",`${evidencePrefix}-${name}.png`),(await win.webContents.capturePage()).toPNG());
        if(name==="branches"){
          await win.webContents.executeJavaScript("window.__qa.click('إضافة فرع')");
          fs.writeFileSync(path.resolve("out",`${evidencePrefix}-dialog.png`),(await win.webContents.capturePage()).toPNG());
          await win.webContents.executeJavaScript(`(async()=>{const q=window.__qa,dialog=document.querySelector('[role="dialog"]'),nodes=dialog.querySelectorAll('button'),last=nodes[nodes.length-1];last.focus();last.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true}));q.check(document.activeElement===dialog.querySelector('input'),'Dialog traps keyboard focus');dialog.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));await q.wait(()=>!document.querySelector('[role="dialog"]'),'Escape closes dialog');q.check(true,'Dialog supports keyboard dismissal');})()`);
        }
        if(name==="locations"){
          win.setSize(1100,700);await new Promise(resolve=>setTimeout(resolve,100));
          await win.webContents.executeJavaScript("window.__qa.check(document.documentElement.scrollWidth<=innerWidth,'No horizontal page overflow at minimum desktop width')");
          fs.writeFileSync(path.resolve("out",`${evidencePrefix}-locations-1100.png`),(await win.webContents.capturePage()).toPNG());
          await win.webContents.executeJavaScript(`(async()=>{const q=window.__qa;await q.click('إضافة موقع جذري');const box=document.querySelector('[role="dialog"]').getBoundingClientRect();q.check(box.width<=innerWidth&&box.height<=innerHeight-40,'Location dialog fits the minimum supported desktop size');})()`);
          fs.writeFileSync(path.resolve("out",`${evidencePrefix}-dialog-1100.png`),(await win.webContents.capturePage()).toPNG());
          await win.webContents.executeJavaScript("window.__qa.click('إلغاء',document.querySelector('[role=dialog]'))");win.setSize(1440,900);
        }
        if(name==="inventory"){
          // Controlled adverse-state fixture only in this runner's fresh disposable DB.
          // Production services intentionally prevent deactivation with pending work.
          if(fs.existsSync(path.join(profile,"active-dataset")))throw Error("Expected fresh QA dataset");
          const id=await win.webContents.executeJavaScript("window.__qa.unavailable.id");
          const fixturePath=path.resolve(profile,"warehouse.sqlite");
          if(path.dirname(fixturePath)!==path.resolve(profile))throw Error("Invalid fixture path");
          const fixture=new (require("better-sqlite3"))(fixturePath,{fileMustExist:true});
          try {
            fixture.pragma("foreign_keys=ON");
            if(fixture.prepare("UPDATE locations SET status='inactive',version=version+1 WHERE id=? AND code='OLD'").run(id).changes!==1)throw Error("Missing adverse-state fixture");
            if(fixture.pragma("integrity_check",{simple:true})!=="ok"||fixture.pragma("foreign_key_check").length)throw Error("Invalid fixture database");
          }finally{fixture.close();}
        }
        if (name === "inventory-live-history") {
          const historyPaintMs = await win.webContents.executeJavaScript("window.__qa.historyPaintMs");
          console.log("Inventory history navigation and paint (ms)", historyPaintMs);
          win.setSize(1100, 700);
          await win.webContents.executeJavaScript(`(async () => {
            const { check, wait } = window.__qa;
            const report = document.querySelector(".inventory-report");
            await wait(() => innerWidth <= 1100, "minimum window width");
            check(getComputedStyle(report).direction === "rtl" && document.documentElement.scrollWidth <= innerWidth,
              "Arabic Inventory history fits the minimum desktop width");
            check(document.querySelector(".table-wrap").getBoundingClientRect().height > innerHeight &&
              document.scrollingElement.scrollHeight > innerHeight, "A full history page can scroll");
            document.querySelector(".inventory-nav a").focus();
          })()`);
          win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Tab" });
          win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Tab" });
          await win.webContents.executeJavaScript(`(async () => {
            const { check, wait } = window.__qa;
            const next = document.querySelectorAll(".inventory-nav a")[1];
            await wait(() => document.activeElement === next, "Tab advances within Inventory navigation");
            check(next.matches(":focus-visible") && getComputedStyle(next).outlineStyle !== "none",
              "Tab advances within Inventory navigation and keeps a visible outline");
          })()`);
          fs.writeFileSync(path.resolve("out", `${evidencePrefix}-inventory-history-1100.png`),
            (await win.webContents.capturePage()).toPNG());
          win.setSize(1440, 900);
          const scope = await win.webContents.executeJavaScript("({ item: window.__qa.decimalItem, location: window.__qa.root.id })");
          const fixture = new (require("better-sqlite3"))(path.join(profile, "warehouse.sqlite"), { fileMustExist: true });
          try {
            fixture.pragma("foreign_keys=ON");
            if (fixture.prepare("UPDATE balances SET qty=? WHERE item=? AND location=? AND qty=0")
              .run(9223372036854775807n, scope.item, scope.location).changes !== 1) throw Error("Missing zero-balance fixture");
          } finally {
            fixture.close();
          }
        }
        if (name === "inventory-discrepancy") {
          fs.writeFileSync(path.resolve("out", `${evidencePrefix}-inventory-consistency.png`),
            (await win.webContents.capturePage()).toPNG());
        }
      }
      const checks=await win.webContents.executeJavaScript("window.__qa.checks");
      fs.writeFileSync(path.resolve("out",`${largeCount ? "phase5-5-stage1-large-count" : evidencePrefix}-ui-checks.json`),JSON.stringify(checks,null,2)+"\n");
      console.log("Warehouse UI smoke passed",JSON.stringify({checks:checks.length}));clearTimeout(deadline);app.quit();
    }catch(error){console.error(error);clearTimeout(deadline);app.exit(1);}
  });
});
require(path.resolve("out/main/index.js"));
