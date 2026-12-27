// Prop firm presets inspired by PropFirmMatch (CFD & Futures) + timezone options

export const TIMEZONES = [
  { id: 'Asia/Kolkata', label: 'India (IST, UTC+5:30)' },
  { id: 'UTC', label: 'UTC (GMT+0)' },
  { id: 'America/New_York', label: 'New York (EST/EDT)' },
  { id: 'America/Chicago', label: 'Chicago (CST/CDT)' },
  { id: 'Europe/London', label: 'London (GMT/BST)' },
  { id: 'Asia/Dubai', label: 'Dubai (GST, UTC+4)' },
  { id: 'Asia/Singapore', label: 'Singapore (SGT, UTC+8)' }
];

export const FIRM_DIRECTORY = [
  // CFD / Forex
  { id:'ftmo', name:'FTMO', short:'FT', type:'CFD', color:'#0f172a', rating:4.5, country:'CZ', years:'10+ yrs', maxAlloc:'$400K', platforms:['MT5','cTrader','MT4','TradingView'], defaultSplit:80, defaultSize:100000, defaultTarget:10, defaultDll:5, defaultMaxDd:10, ddMode:'Static', dllMode:'Balance/Equity', consistencyPct:0, minDays:4, inactivityDays:30, newsRule:'Restricted ±2m', weekendRule:'No (Standard)', slRequired:false, maxRiskPct:0, copyTrading:true, eaAllowed:true, payoutFreq:'14 days', feeExample:540 },
  { id:'the5ers', name:'The5ers', short:'5%', type:'CFD', color:'#dc2626', rating:4.7, country:'GB', years:'10+ yrs', maxAlloc:'$1.33M', platforms:['MT5','cTrader','TradingView'], defaultSplit:80, defaultSize:100000, defaultTarget:8, defaultDll:5, defaultMaxDd:10, ddMode:'Static', dllMode:'Balance', consistencyPct:0, minDays:3, inactivityDays:30, newsRule:'Restricted ±2m', weekendRule:'Yes', slRequired:true, maxRiskPct:2, copyTrading:true, eaAllowed:true, payoutFreq:'14 days', feeExample:495 },
  { id:'e8', name:'E8 Markets', short:'E8', type:'CFD', color:'#0284c7', rating:4.8, country:'US', years:'5 yrs', maxAlloc:'$1.1M', platforms:['cTrader','MT5','TradeLocker'], defaultSplit:80, defaultSize:100000, defaultTarget:8, defaultDll:5, defaultMaxDd:8, ddMode:'Static', dllMode:'Equity', consistencyPct:0, minDays:0, inactivityDays:30, newsRule:'Allowed', weekendRule:'Yes', slRequired:false, maxRiskPct:0, copyTrading:true, eaAllowed:true, payoutFreq:'8–14 days', feeExample:488 },
  { id:'fundingpips', name:'FundingPips', short:'FP', type:'CFD', color:'#2563eb', rating:4.5, country:'AE', years:'4 yrs', maxAlloc:'$300K', platforms:['cTrader','Match-Trader','MT5'], defaultSplit:80, defaultSize:50000, defaultTarget:8, defaultDll:5, defaultMaxDd:10, ddMode:'Static', dllMode:'Equity', consistencyPct:0, minDays:3, inactivityDays:30, newsRule:'Restricted ±5m', weekendRule:'Yes', slRequired:false, maxRiskPct:0, copyTrading:true, eaAllowed:true, payoutFreq:'7–14 days', feeExample:299 },
  { id:'fundednext', name:'FundedNext', short:'FN', type:'CFD', color:'#4f46e5', rating:4.4, country:'AE', years:'4 yrs', maxAlloc:'$300K', platforms:['MT5','cTrader','Match-Trader'], defaultSplit:80, defaultSize:100000, defaultTarget:8, defaultDll:5, defaultMaxDd:10, ddMode:'Static', dllMode:'Balance', consistencyPct:0, minDays:5, inactivityDays:30, newsRule:'Allowed (40%)', weekendRule:'Yes', slRequired:false, maxRiskPct:0, copyTrading:true, eaAllowed:true, payoutFreq:'14 days', feeExample:519 },
  { id:'maven', name:'Maven Trading', short:'MV', type:'CFD', color:'#0d9488', rating:4.2, country:'AE', years:'4 yrs', maxAlloc:'$200K', platforms:['MT5','Match-Trader'], defaultSplit:80, defaultSize:50000, defaultTarget:8, defaultDll:4, defaultMaxDd:8, ddMode:'Static', dllMode:'Equity', consistencyPct:20, minDays:3, inactivityDays:30, newsRule:'Restricted ±2m', weekendRule:'Yes', slRequired:false, maxRiskPct:1, copyTrading:false, eaAllowed:false, payoutFreq:'10 days', feeExample:185 },
  { id:'alpha', name:'Alpha Capital', short:'AC', type:'CFD', color:'#0369a1', rating:4.4, country:'GB', years:'4 yrs', maxAlloc:'$400K', platforms:['cTrader','DXTrade','MT5'], defaultSplit:80, defaultSize:100000, defaultTarget:10, defaultDll:5, defaultMaxDd:10, ddMode:'Static', dllMode:'Balance', consistencyPct:40, minDays:3, inactivityDays:30, newsRule:'Restricted ±2m', weekendRule:'Yes (Swing)', slRequired:false, maxRiskPct:0, copyTrading:true, eaAllowed:false, payoutFreq:'14 days', feeExample:497 },
  { id:'aquafunded', name:'AquaFunded', short:'AQ', type:'CFD', color:'#0891b2', rating:4.4, country:'AE', years:'3 yrs', maxAlloc:'$400K', platforms:['TradeLocker','cTrader','MT5'], defaultSplit:90, defaultSize:50000, defaultTarget:8, defaultDll:5, defaultMaxDd:8, ddMode:'Static', dllMode:'Equity', consistencyPct:0, minDays:3, inactivityDays:30, newsRule:'Allowed', weekendRule:'Yes', slRequired:false, maxRiskPct:0, copyTrading:true, eaAllowed:true, payoutFreq:'14 days', feeExample:270 },
  { id:'blueberry', name:'Blueberry Funded', short:'BB', type:'CFD', color:'#1d4ed8', rating:4.1, country:'VU', years:'2 yrs', maxAlloc:'$400K', platforms:['TradeLocker','MT5'], defaultSplit:80, defaultSize:50000, defaultTarget:10, defaultDll:4, defaultMaxDd:10, ddMode:'Static', dllMode:'Balance', consistencyPct:0, minDays:3, inactivityDays:30, newsRule:'Restricted ±2m', weekendRule:'Yes', slRequired:false, maxRiskPct:2, copyTrading:true, eaAllowed:true, payoutFreq:'14 days', feeExample:275 },
  { id:'toponefx', name:'Top One Trader', short:'T1', type:'CFD', color:'#111827', rating:4.4, country:'US', years:'3 yrs', maxAlloc:'$600K', platforms:['TradeLocker','MT5','Match-Trader'], defaultSplit:80, defaultSize:50000, defaultTarget:8, defaultDll:5, defaultMaxDd:8, ddMode:'Trailing', dllMode:'Equity', consistencyPct:20, minDays:0, inactivityDays:30, newsRule:'Allowed', weekendRule:'Yes', slRequired:false, maxRiskPct:0, copyTrading:true, eaAllowed:true, payoutFreq:'14 days', feeExample:260 },

  // Futures
  { id:'topstep', name:'Topstep', short:'TS', type:'Futures', color:'#0ea5e9', rating:4.6, country:'US', years:'12+ yrs', maxAlloc:'$750K', platforms:['ProjectX','TopstepX','Tradovate'], defaultSplit:90, defaultSize:50000, defaultTargetUsd:3000, defaultDllUsd:1000, defaultMaxDdUsd:2000, ddMode:'EOD Trailing', dllMode:'Soft Lock', lockAtStarting:true, consistencyPct:50, minDays:5, inactivityDays:30, maxContracts:'5 Minis / 50 Micros', qualifyingDays:5, qualifyingMinUsd:200, payoutBufferUsd:0, payoutCapUsd:5000, flatByTime:'3:10 PM CT', evalFee:49, payoutFreq:'5 winning days' },
  { id:'apex', name:'Apex Trader Funding', short:'AX', type:'Futures', color:'#b45309', rating:4.1, country:'US', years:'5 yrs', maxAlloc:'$3M', platforms:['Rithmic','Tradovate'], defaultSplit:100, defaultSize:50000, defaultTargetUsd:3000, defaultDllUsd:0, defaultMaxDdUsd:2500, ddMode:'Intraday Trailing', dllMode:'None', lockAtStarting:true, consistencyPct:30, minDays:7, inactivityDays:30, maxContracts:'10 Minis / 100 Micros', qualifyingDays:8, qualifyingMinUsd:50, payoutBufferUsd:2600, payoutCapUsd:2000, flatByTime:'4:59 PM ET', evalFee:147, payoutFreq:'8 trading days' },
  { id:'mffu', name:'MyFundedFutures', short:'MF', type:'Futures', color:'#16a34a', rating:4.6, country:'US', years:'3 yrs', maxAlloc:'$600K', platforms:['Tradovate','ProjectX','TradingView'], defaultSplit:90, defaultSize:50000, defaultTargetUsd:3000, defaultDllUsd:0, defaultMaxDdUsd:2000, ddMode:'EOD Trailing', dllMode:'None', lockAtStarting:true, consistencyPct:40, minDays:0, inactivityDays:30, maxContracts:'5 Minis / 50 Micros', qualifyingDays:5, qualifyingMinUsd:150, payoutBufferUsd:2100, payoutCapUsd:2500, flatByTime:'4:10 PM ET', evalFee:97, payoutFreq:'5 winning days' },
  { id:'tradeify', name:'Tradeify', short:'TY', type:'Futures', color:'#0f766e', rating:4.5, country:'US', years:'2 yrs', maxAlloc:'$750K', platforms:['Tradovate','TradingView','ProjectX'], defaultSplit:90, defaultSize:50000, defaultTargetUsd:3000, defaultDllUsd:0, defaultMaxDdUsd:2000, ddMode:'EOD Trailing', dllMode:'None', lockAtStarting:true, consistencyPct:20, minDays:0, inactivityDays:30, maxContracts:'5 Minis / 50 Micros', qualifyingDays:5, qualifyingMinUsd:150, payoutBufferUsd:2100, payoutCapUsd:2000, flatByTime:'4:10 PM ET', evalFee:119, payoutFreq:'Straight / 5d' },
  { id:'tpt', name:'Take Profit Trader', short:'TP', type:'Futures', color:'#ea580c', rating:4.5, country:'US', years:'4 yrs', maxAlloc:'$750K', platforms:['Tradovate','NinjaTrader','TradingView'], defaultSplit:80, defaultSize:50000, defaultTargetUsd:3000, defaultDllUsd:1100, defaultMaxDdUsd:2000, ddMode:'EOD Trailing', dllMode:'Hard Breach', lockAtStarting:true, consistencyPct:50, minDays:5, inactivityDays:30, maxContracts:'6 Minis / 60 Micros', qualifyingDays:5, qualifyingMinUsd:100, payoutBufferUsd:2000, payoutCapUsd:0, flatByTime:'5:00 PM ET', evalFee:170, payoutFreq:'Daily above buffer' },
  { id:'ftmo_fut', name:'FTMO Futures', short:'FF', type:'Futures', color:'#0f172a', rating:4.7, country:'CZ', years:'New · 10+ yrs', maxAlloc:'$450K', platforms:['Tradovate','NinjaTrader','TradingView'], defaultSplit:80, defaultSize:50000, defaultTargetUsd:3000, defaultDllUsd:1000, defaultMaxDdUsd:2000, ddMode:'EOD Trailing', dllMode:'Soft Lock', lockAtStarting:true, consistencyPct:40, minDays:5, inactivityDays:30, maxContracts:'5 Minis / 50 Micros', qualifyingDays:5, qualifyingMinUsd:150, payoutBufferUsd:0, payoutCapUsd:5000, flatByTime:'4:10 PM ET', evalFee:129, payoutFreq:'14 days' },
  { id:'topone_fut', name:'Top One Futures', short:'TF', type:'Futures', color:'#1e293b', rating:4.7, country:'US', years:'1 yr · 3 yrs', maxAlloc:'$4.2M', platforms:['Tradovate','BlackArrow','ProjectX'], defaultSplit:90, defaultSize:50000, defaultTargetUsd:3000, defaultDllUsd:0, defaultMaxDdUsd:2000, ddMode:'EOD Trailing', dllMode:'None', lockAtStarting:true, consistencyPct:30, minDays:5, inactivityDays:30, maxContracts:'5 Minis / 50 Micros', qualifyingDays:5, qualifyingMinUsd:150, payoutBufferUsd:2000, payoutCapUsd:2500, flatByTime:'4:10 PM ET', evalFee:99, payoutFreq:'10 days' },
  { id:'tradeday', name:'TradeDay', short:'TD', type:'Futures', color:'#047857', rating:4.5, country:'US', years:'6 yrs', maxAlloc:'$750K', platforms:['Tradovate','Jigsaw','Finamark'], defaultSplit:90, defaultSize:50000, defaultTargetUsd:3000, defaultDllUsd:0, defaultMaxDdUsd:2000, ddMode:'EOD Trailing', dllMode:'None', lockAtStarting:true, consistencyPct:30, minDays:7, inactivityDays:30, maxContracts:'5 Minis / 50 Micros', qualifyingDays:7, qualifyingMinUsd:100, payoutBufferUsd:2100, payoutCapUsd:0, flatByTime:'4:10 PM ET', evalFee:99, payoutFreq:'On-demand' },
  { id:'earn2trade', name:'Earn2Trade', short:'E2', type:'Futures', color:'#334155', rating:4.3, country:'US', years:'10+ yrs', maxAlloc:'$1M', platforms:['BlackArrow','NinjaTrader','Rithmic'], defaultSplit:80, defaultSize:50000, defaultTargetUsd:3000, defaultDllUsd:1100, defaultMaxDdUsd:2000, ddMode:'EOD Trailing', dllMode:'Hard Breach', lockAtStarting:true, consistencyPct:30, minDays:10, inactivityDays:30, maxContracts:'6 Minis', qualifyingDays:10, qualifyingMinUsd:0, payoutBufferUsd:0, payoutCapUsd:0, flatByTime:'4:50 PM ET', evalFee:170, payoutFreq:'Monthly' },
  { id:'the5ers_fut', name:'The5ers Futures', short:'5F', type:'Futures', color:'#b91c1c', rating:4.6, country:'GB', years:'New · 10+ yrs', maxAlloc:'$375K', platforms:['BlackArrow'], defaultSplit:85, defaultSize:50000, defaultTargetUsd:3000, defaultDllUsd:1000, defaultMaxDdUsd:2000, ddMode:'EOD Trailing', dllMode:'Soft Lock', lockAtStarting:true, consistencyPct:35, minDays:5, inactivityDays:30, maxContracts:'5 Minis / 50 Micros', qualifyingDays:5, qualifyingMinUsd:150, payoutBufferUsd:2000, payoutCapUsd:3000, flatByTime:'4:10 PM ET', evalFee:109, payoutFreq:'14 days' }
];

export function createSeedData(todayStr) {
  return {
    settings: {
      theme: 'system',
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata',
      dailyHighImpactNotif: true,
      dailyNotifTime: '08:00',
      inactivityNotif: true,
      defaultNewsWindow: '±2 minutes'
    },
    accounts: [
      {
        id:'acc_demo_ftmo', firmId:'ftmo', firmName:'FTMO', short:'FT', color:'#0f172a', type:'CFD',
        nickname:'FTMO Swing 100K', accountNumber:'1510924831', platform:'MT5',
        size:100000, balance:106420, equity:106880, highWaterMark:106420, dayStartBalance:105740,
        phase:'Funded', status:'Active', profitTargetUsd:0, dllUsd:5000, dllMode:'Balance/Equity',
        maxDdUsd:10000, ddMode:'Static', lockAtStarting:false, consistencyPct:0, inactivityDays:30,
        lastTradedDate:'2026-12-26', minDays:4, tradingDays:9, qualifyingDays:0, qualifyingMinUsd:0,
        maxContracts:'', flatByTime:'', payoutBufferUsd:0, payoutCapUsd:0, maxRiskPct:2,
        newsRule:'Allowed (Swing)', weekendRule:'Yes (Swing)', slRequired:false, copyTrading:true, eaAllowed:true,
        profitSplit:80, payoutFreq:'14 days', nextPayout:'2027-01-06', resets:0, startedAt:'2026-11-12',
        ledger:[
          { id:'l1', date:'2026-11-12', kind:'Challenge Fee', gross:540, net:-540, note:'100K Swing 2-Step' },
          { id:'l2', date:'2026-12-10', kind:'Payout', gross:3400, net:2720, note:'First payout (80%)' }
        ]
      },
      {
        id:'acc_demo_5ers', firmId:'the5ers', firmName:'The5ers', short:'5%', color:'#dc2626', type:'CFD',
        nickname:'High Stakes 100K', accountNumber:'5R-882104', platform:'MT5',
        size:100000, balance:104850, equity:104850, highWaterMark:105200, dayStartBalance:105100,
        phase:'Phase 1', status:'Active', profitTargetUsd:8000, dllUsd:5000, dllMode:'Balance',
        maxDdUsd:10000, ddMode:'Static', lockAtStarting:false, consistencyPct:0, inactivityDays:30,
        lastTradedDate:'2026-11-24', minDays:3, tradingDays:6, qualifyingDays:0, qualifyingMinUsd:0,
        maxContracts:'', flatByTime:'', payoutBufferUsd:0, payoutCapUsd:0, maxRiskPct:2,
        newsRule:'Restricted ±2m', weekendRule:'Yes', slRequired:true, copyTrading:true, eaAllowed:true,
        profitSplit:80, payoutFreq:'14 days', nextPayout:'—', resets:0, startedAt:'2026-11-10',
        ledger:[{ id:'l3', date:'2026-11-10', kind:'Challenge Fee', gross:495, net:-495, note:'High Stakes Step 1' }]
      },
      {
        id:'acc_demo_ts', firmId:'topstep', firmName:'Topstep', short:'TS', color:'#0ea5e9', type:'Futures',
        nickname:'50K XFA #1', accountNumber:'XFA-50112', platform:'ProjectX',
        size:50000, balance:52840, equity:52840, highWaterMark:52990, dayStartBalance:52320,
        phase:'Funded', status:'Active', profitTargetUsd:0, dllUsd:1000, dllMode:'Soft Lock',
        maxDdUsd:2000, ddMode:'EOD Trailing', lockAtStarting:true, consistencyPct:50, inactivityDays:30,
        lastTradedDate:'2026-12-26', minDays:5, tradingDays:7, qualifyingDays:4, qualifyingMinUsd:200,
        maxContracts:'3 Minis / 30 Micros', flatByTime:'3:10 PM CT', payoutBufferUsd:0, payoutCapUsd:5000, maxRiskPct:0,
        newsRule:'Allowed', weekendRule:'No (Intraday)', slRequired:false, copyTrading:true, eaAllowed:false,
        profitSplit:90, payoutFreq:'5 winning days', nextPayout:'1 day away', resets:0, startedAt:'2026-11-28',
        ledger:[
          { id:'l4', date:'2026-11-28', kind:'Challenge Fee', gross:49, net:-49, note:'50K Combine' },
          { id:'l5', date:'2026-12-09', kind:'Activation Fee', gross:149, net:-149, note:'XFA Activation' },
          { id:'l6', date:'2026-12-19', kind:'Payout', gross:1500, net:1350, note:'Payout #1 (90%)' }
        ]
      }
    ],
    trades: [
      { id:'t1', mode:'structured', date:'2026-12-26', time:'09:45', accountId:'acc_demo_ftmo', title:'XAUUSD London Sweep', symbol:'XAUUSD', direction:'Long', outcome:'Win', size:1.2, unit:'lots', entry:'2624.50', sl:'2621.00', tp:'2630.50', exit:'2630.20', riskPct:0.8, pnl:680, setup:'London Sweep', beforeChart:'', afterChart:'', whyNote:'Clean sweep of Asia low.', duringNote:'Moved SL to BE at +1R.', afterNote:'Hit TP before NY open.', learnedNote:'Patience pays.' },
      { id:'t2', mode:'manual', date:'2026-12-26', time:'15:10', accountId:'acc_demo_ts', title:'MNQ NY ORB Short', symbol:'MNQ', direction:'Short', outcome:'Win', size:4, unit:'contracts', entry:'21682', sl:'21712', tp:'21615', exit:'21617', riskPct:0.5, pnl:520, setup:'NY Opening Range', beforeChart:'', afterChart:'', whyNote:'Waited for 9:45 retest.', duringNote:'Held calmly.', afterNote:'Closed near low.', learnedNote:'Stick to A+ retests.' },
      { id:'t3', mode:'structured', date:todayStr, time:'11:00', accountId:'acc_demo_ftmo', title:'EURUSD Breakout', symbol:'EURUSD', direction:'Long', outcome:'Open', size:1, unit:'lots', entry:'1.0410', sl:'1.0385', tp:'1.0465', exit:'', riskPct:0.5, pnl:0, setup:'Breakout, London', beforeChart:'', afterChart:'', whyNote:'Higher low holding.', duringNote:'In trade.', afterNote:'', learnedNote:'' }
    ]
  };
}
