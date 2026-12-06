const assert=require('assert/strict');
if(!process.env.DATABASE_URL?.includes('gdaipai-regression-')) throw new Error('Use isolated regression runner');
const db=require('../models');
const {submitAuctionTask}=require('./task');
const {createProductService,productService}=require('./proxy');
(async()=>{
  db.raw.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(9101,'deadline-user','test','user')").run();
  const context={user:{id:9101,role:'user'},actingUser:{id:9101,role:'user',bid_strategy_scope:'all'}};
  const base={product_url:'n1247281943',max_price:24000,strategy:'direct',product_title:'ended product',product_image_url:'https://example.com/image.jpg',current_price:20000,tax_type:'tax_zero',product_type:'normal',shipping_fee_text:'580円'};
  const expired = new Date(Date.now() - 60_000).toISOString();
  const endedProduct = {
    auctionId: base.product_url, title: base.product_title, currentPrice: base.current_price,
    productType: 'normal', endTime: expired, auctionStatus: 'closed'
  };
  const before=db.raw.serialize();
  await assert.rejects(submitAuctionTask(context,{...base,client_request_id:'ended-batch'},{
    database:db, strictBatch:true,
    fetchProduct:async()=>({success:true,source:'http',data:endedProduct})
  }),/商品已结束/);
  assert.deepEqual(db.raw.serialize(),before,'Batch submission still rejects ended auction before creating a task');

  const invalidId = '253585279';
  const invalidProduct = createProductService({
    httpFetcher: async () => '<title>日本最大級のネットオークション・フリマアプリ</title><main>指定されたページは存在しません</main>'
  });
  for (const body of [
    {product_url:invalidId,max_price:9000,current_price:0,product_title:'日本最大級のネットオークション・フリマアプリ'},
    {...base,product_url:invalidId,end_time:'2099-01-01T10:00:00+09:00'}
  ]) {
    await assert.rejects(submitAuctionTask(context,body,{database:db,fetchProduct:invalidProduct.fetchProduct}),{
      statusCode:404,message:/商品不存在或已删除/
    });
  }
  const timeout=Object.assign(new Error('服务器网络问题，请稍后重试！'),{statusCode:502});
  await assert.rejects(submitAuctionTask(context,{product_url:invalidId,max_price:9000},{
    database:db,fetchProduct:async()=>{throw timeout;}
  }),{statusCode:502});
  assert.deepEqual(db.raw.serialize(),before,'Invalid and unavailable products must not make any database writes');

  const account=db.raw.prepare('SELECT id FROM yahoo_accounts WHERE is_primary=1').get();
  db.raw.prepare("UPDATE yahoo_accounts SET heartbeat_at=?,instance_id='deadline-test-instance',enabled=1 WHERE id=?").run(Date.now(),account.id);
  const future = new Date(Date.now() + 4 * 60_000).toISOString();
  const noRefetch = async () => { throw new Error('Verified snapshot must not refetch on deadline or status'); };
  for (const type of ['normal', 'store']) {
    const auctionId = type === 'normal' ? base.product_url : 'm1254426110';
    productService.cacheProduct({...endedProduct, auctionId, productType:type});
    for (const endTime of [expired, future]) {
      const submitted = await submitAuctionTask(context, {
        ...base, product_url:auctionId, product_type:type, end_time:endTime
      }, {database:db,fetchProduct:noRefetch});
      assert.ok(submitted.task_id);
      const snapshot = db.raw.prepare('SELECT end_time FROM products WHERE product_id=?').get(auctionId);
      assert.equal(snapshot.end_time,endTime,'Store the deadline supplied by the client');
      const task = db.raw.prepare('SELECT max_price,strategy,status FROM tasks WHERE id=?').get(submitted.task_id);
      assert.deepEqual(task,{max_price:24000,strategy:'direct',status:'pending'});
    }
  }
  const fetched = await submitAuctionTask(context, {product_url:base.product_url,max_price:24000},{
    database:db, fetchProduct:async()=>({success:true,source:'http',data:endedProduct})
  });
  assert.ok(fetched.task_id,'Fetching missing details for a single submission must not restart deadline checks');
  db.raw.close();console.log('Single auction submissions do not repeat deadline or closed-status checks; batch and invalid IDs remain guarded');
})().catch(e=>{console.error(e);process.exitCode=1;});
