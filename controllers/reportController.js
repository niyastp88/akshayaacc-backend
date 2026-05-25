import Transaction from "../models/Transaction.js";
import Balance from "../models/Balance.js";
import ExpenseTx from "../models/ExpenseTx.js";
import BalanceTx from "../models/BalanceTx.js";

// Controller to generate daily transactional reports and running balances
export const getFinancialReport = async (req, res) => {
  try {
    const { from, to } = req.query;

    if (!from || !to) {
      return res.status(400).json({ message: "From and To dates are required parameters" });
    }

    const start = new Date(from);
    const end = new Date(to);
    end.setDate(end.getDate() + 1);

    const balance = await Balance.findOne();

    let cash = balance?.openingCash || 0;
    let sbiCurrent = balance?.openingSbiCurrentBank || 0;
    let sbiSavings = balance?.openingSbiSavingsBank || 0;
    let edistrict = balance?.openingEdistrict || 0;
    let psa = balance?.openingPSA || 0;

    // Fetch all records prior to the start date
    const [prevTransactions, prevExpenses, prevBalances] = await Promise.all([
      Transaction.find({ date: { $lt: start } }),
      ExpenseTx.find({ date: { $lt: start } }),
      BalanceTx.find({ date: { $lt: start } }),
    ]);

    const prevAll = [
      ...prevTransactions.map((t) => ({ ...t.toObject(), category: "tx" })),
      ...prevExpenses.map((e) => ({ ...e.toObject(), category: "expense" })),
      ...prevBalances.map((b) => ({ ...b.toObject(), category: "balance" })),
    ];

    prevAll.sort((a, b) => new Date(a.date) - new Date(b.date));

    // T+1 Settlement ട്രാക്ക് ചെയ്യാൻ ഹിസ്റ്ററി മാപ്പ്
    const prevDayGpayMap = {};

    prevAll.forEach((item) => {
      const dateStr = item.date.toISOString().split("T")[0];
      
      if (item.category === "tx") {
        // 🟢 തിരുത്തിയത്: ടോട്ടൽ എമൗണ്ട് കൂട്ടി ജിപേ കുറയ്ക്കുന്നതിന് പകരം, കയ്യിൽ കിട്ടുന്ന യഥാർത്ഥ ക്യാഷ് (splitCash) മാത്രം കൂട്ടുന്നു.
        cash += item.splitCash || 0;
        
        sbiCurrent -= item.bankAmount || 0;
        edistrict -= item.edistrictAmount || 0;
        psa -= item.psaAmount || 0;

        // അതത് ദിവസത്തെ ജിപേ തുക വാലറ്റിലേക്ക് മാറ്റുന്നു
        prevDayGpayMap[dateStr] = (prevDayGpayMap[dateStr] || 0) + (item.gpayAmount || 0);
      } else if (item.category === "expense") {
        cash -= item.amount;
      } else if (item.category === "balance") {
        if (item.type === "SBI Current Account") {
          cash -= item.amount;
          sbiCurrent += item.amount;
        } else if (item.type === "SBI Savings Account") {
          cash -= item.amount;
          sbiSavings += item.amount;
        } else if (item.type === "Edistrict") {
          sbiCurrent -= item.amount;
          edistrict += item.amount;
        } else if (item.type === "PSA") {
          psa += item.amount;
        }
      }

      // T+1 Settlement Logic (History)
      const currentItemDate = new Date(dateStr);
      currentItemDate.setDate(currentItemDate.getDate() - 1);
      const yesterdayStr = currentItemDate.toISOString().split("T")[0];

      if (prevDayGpayMap[yesterdayStr]) {
        sbiCurrent += prevDayGpayMap[yesterdayStr];
        delete prevDayGpayMap[yesterdayStr];
      }
    });

    // From Date-ന് തൊട്ട് മുൻപത്തെ ദിവസത്തെ ജിപേ ബാങ്കിലേക്ക് ക്രെഡിറ്റ് ആയോ എന്ന് ഉറപ്പുവരുത്തുന്നു
    const dayBeforeStart = new Date(start);
    dayBeforeStart.setDate(dayBeforeStart.getDate() - 1);
    const dayBeforeStartStr = dayBeforeStart.toISOString().split("T")[0];
    if (prevDayGpayMap[dayBeforeStartStr]) {
      sbiCurrent += prevDayGpayMap[dayBeforeStartStr];
    }

    // Fetch records for the currently requested date window
    const [transactions, expenses, balances] = await Promise.all([
      Transaction.find({ date: { $gte: start, $lt: end } }),
      ExpenseTx.find({ date: { $gte: start, $lt: end } }),
      BalanceTx.find({ date: { $gte: start, $lt: end } }),
    ]);

    let totalCash = 0;
    let totalGpay = 0;
    let totalProfit = 0;

    const all = [
      ...transactions.map((t) => ({ ...t.toObject(), category: "tx" })),
      ...expenses.map((e) => ({ ...e.toObject(), category: "expense" })),
      ...balances.map((b) => ({ ...b.toObject(), category: "balance" })),
    ];

    all.sort((a, b) => new Date(a.date) - new Date(b.date));

    const groupedDays = {};

    all.forEach((item) => {
      const date = item.date.toISOString().split("T")[0];
      let name = "";
      let cashIn = 0;
      let bankIn = 0;
      let out = 0;
      let ed = 0;
      let psaAdd = 0;
      let psaDeduct = 0;
      let currentbankAdd = 0;
      let savingsbankAdd = 0;
      let edAdd = 0;
      let gpayAmount = 0;
      let splitCash = 0; // 🟢 ഗ്രൂപ്പിംഗിനായി സ്പ്ലിറ്റ് ക്യാഷ് എടുത്തു

      if (item.category === "tx") {
        name = item.serviceName;
        cashIn = item.cashAmount || 0;
        bankIn = item.bankAmount || 0;
        ed = item.edistrictAmount || 0;
        psaDeduct = item.psaAmount || 0;
        gpayAmount = item.gpayAmount || 0;
        splitCash = item.splitCash || 0; // 🟢

        totalCash += item.splitCash || 0;
        totalGpay += item.gpayAmount || 0;
        totalProfit += item.profit || 0;
      } else if (item.category === "expense") {
        name = item.expenseName;
        out = item.amount;
        totalCash -= item.amount || 0;
      } else if (item.category === "balance") {
        name = item.type;
        if (item.type === "SBI Current Account") {
          out = item.amount;
          currentbankAdd = item.amount;
        } else if (item.type === "SBI Savings Account") {
          out = item.amount;
          savingsbankAdd = item.amount;
        } else if (item.type === "Edistrict") {
          currentbankAdd = currentbankAdd - item.amount;
          edAdd += item.amount;
        } else if (item.type === "PSA") {
          psaAdd = item.amount;
        }
      }

      const key = `${date}_${name}`;

      if (!groupedDays[key]) {
        groupedDays[key] = {
          date,
          serviceName: name,
          cashIn: 0,
          bankIn: 0,
          out: 0,
          ed: 0,
          psaAdd: 0,
          psaDeduct: 0,
          currentbankAdd: 0,
          savingsbankAdd: 0,
          edAdd: 0,
          gpayAmount: 0,
          splitCash: 0, // 🟢 ഒബ്‌ജക്റ്റിൽ ഇനിഷ്യലൈസ് ചെയ്തു
        };
      }

      groupedDays[key].cashIn += cashIn;
      groupedDays[key].bankIn += bankIn;
      groupedDays[key].out += out;
      groupedDays[key].ed += ed;
      groupedDays[key].psaAdd += psaAdd;
      groupedDays[key].psaDeduct += psaDeduct;
      groupedDays[key].currentbankAdd += currentbankAdd;
      groupedDays[key].savingsbankAdd += savingsbankAdd;
      groupedDays[key].edAdd += edAdd;
      groupedDays[key].gpayAmount += gpayAmount;
      groupedDays[key].splitCash += splitCash; // 🟢 ദിവസേനയുള്ള സ്പ്ലിറ്റ് ക്യാഷ് കൂട്ടുന്നു
    });

    let result = Object.values(groupedDays);
    result.sort((a, b) => new Date(a.date) - new Date(b.date));

    // ഈ വിൻഡോയിലെ ഓരോ ദിവസത്തെയും ആകെ ജിപേ സൂക്ഷിക്കുന്ന മാപ്പ്
    const currentWindowGpay = {};
    result.forEach((row) => {
      currentWindowGpay[row.date] = (currentWindowGpay[row.date] || 0) + row.gpayAmount;
    });

    // Calculate final running balances step-by-step
    result = result.map((row) => {
      // 🟢 തിരുത്തിയത്: ടോട്ടൽ ഇൻകമിങ് കൂട്ടുന്നതിന് പകരം കയ്യിൽ കിട്ടിയ പണം (row.splitCash) മാത്രം കൂട്ടുന്നു. ജിപേ ഓട്ടോമാറ്റിക്കായി ഇതിൽ നിന്നും ഒഴിവാകും!
      cash += row.splitCash;
      cash -= row.out;

      // എക്സിസ്റ്റിംഗ് ബാങ്ക് കാൽക്കുലേഷൻ
      sbiCurrent = sbiCurrent + row.currentbankAdd - row.bankIn;

      // T+1 Settlement Logic for Current Rows:
      const d = new Date(row.date);
      d.setDate(d.getDate() - 1);
      const yesterdayKey = d.toISOString().split("T")[0];

      if (currentWindowGpay[yesterdayKey]) {
        sbiCurrent += currentWindowGpay[yesterdayKey];
        currentWindowGpay[yesterdayKey] = 0; 
      }

      sbiSavings = sbiSavings + row.savingsbankAdd;
      edistrict -= row.ed;
      edistrict += row.edAdd;
      psa += row.psaAdd;
      psa -= row.psaDeduct;

      return {
        date: row.date,
        serviceName: row.serviceName,
        in: row.cashIn + row.bankIn, // ടേബിളിൽ കാണിക്കുന്ന ടോട്ടൽ ബിസിനസ് ഇൻകമിംഗ് പഴയത് പോലെ തന്നെ വരും
        out: row.out,
        cashBalance: cash, // 🟢 ഇപ്പോൾ ക്യാഷ് ബാലൻസ് 100% കൃത്യമായിരിക്കും
        sbiCurrent, 
        sbiSavings,
        edistrict,
        psa,
      };
    });

    // 🟢 ഇതിനായി getFinancialReport-ന്റെ ഏറ്റവും അവസാന ഭാഗത്ത് മാറ്റം വരുത്താം

// നിലവിലെ ലിസ്റ്റിലെ അവസാനത്തെ വരി എടുക്കുക
const lastRow = result[result.length - 1];
const todayStr = new Date().toISOString().split("T")[0];

// അവസാനത്തെ വരി ഇന്നത്തെ തീയതി അല്ലെങ്കിലും, ഇന്നലത്തെ ജിപേ തുക ക്രെഡിറ്റ് ആകാനുണ്ടെങ്കിൽ:
if (lastRow && lastRow.date !== todayStr) {
  const lastRowDate = new Date(lastRow.date);
  
  // റിപ്പോർട്ടിലെ അവസാന വരിയുടെ തൊട്ടടുത്ത ദിവസത്തെ തീയതി നോക്കുന്നു
  const nextDay = new Date(lastRowDate);
  nextDay.setDate(nextDay.getDate() + 1);
  const nextDayStr = nextDay.toISOString().split("T")[0];

  // ഇന്നലത്തെ ജിപേ തുക ഉണ്ടോ എന്ന് ചെക്ക് ചെയ്യുന്നു
  if (currentWindowGpay[lastRow.date]) {
    sbiCurrent += currentWindowGpay[lastRow.date];
    currentWindowGpay[lastRow.date] = 0; // ക്ലിയർ ചെയ്യുന്നു

    // ഒരു ഡമ്മി റോ (Dummy Row) ആയി ഇന്നത്തെ ബാലൻസ് റിപ്പോർട്ടിലേക്ക് പുഷ് ചെയ്യുന്നു
    result.push({
      date: nextDayStr,
      serviceName: "Paytm Settlement (T+1)",
      in: 0,
      out: 0,
      cashBalance: cash,
      sbiCurrent, // 🟢 ഇവിടെ ഇന്നലത്തെ തുക കൃത്യമായി പ്ലസ് ആയിട്ടുണ്ടാകും
      sbiSavings,
      edistrict,
      psa,
    });
  }
}

// Return status 200 with structured response data JSON (ഇത് നിങ്ങളുടെ പഴയ കോഡ് തന്നെ)
return res.status(200).json({
  data: result,
  totals: {
    cash: totalCash,
    gpay: totalGpay,
    profit: totalProfit,
  },
});

  } catch (error) {
    console.error("Error in financial report generation:", error);
    return res.status(500).json({ message: "Internal Server Error" });
  }
};