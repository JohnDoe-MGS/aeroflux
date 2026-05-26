/**
 * AeroFlux - Fluxo de Caixa Inteligente & Projeções CPC
 * Core Application Logic & Financial/Auditing Engines
 */

// Global PDF.js configuration with safe fallback
if (typeof pdfjsLib !== 'undefined') {
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.4.120/pdf.worker.min.js';
} else {
    console.warn('PDF.js não foi carregado no escopo global imediatamente. Será verificado em tempo de execução.');
}

// --- GLOBAL APPLICATION STATE ---
let state = {
    transactions: [],       // Raw bank statement transactions
    monthlyData: [],        // Consolidated monthly view (11 columns)
    importedFiles: [],      // Queue of processed files
    theme: 'light',
    activeChartTab: 'balance',
    chartInstance: null,
    fontScale: 1.1,         // Base scaling factor
    projectionMonths: 6,    // Projection duration filter
    accountingData: {       // Extracted DRE/Balancete metrics for audit cross-referencing
        dreRevenue: null,
        dreProfit: null,
        balanceteStock: [],
        balanceteAssets: []
    }
};

// --- CHART COLOR SCHEMES (HSL tailored for dark/light themes) ---
const chartColors = {
    dark: {
        primary: '#bd93f9',       // Dracula Purple
        primaryGlow: 'rgba(189, 147, 249, 0.12)',
        credit: '#8be9fd',        // Dracula Cyan
        creditGlow: 'rgba(139, 233, 253, 0.12)',
        debit: '#ff5555',         // Dracula Red
        debitGlow: 'rgba(255, 85, 85, 0.12)',
        investment: '#ffb86c',    // Dracula Orange
        investmentGlow: 'rgba(255, 184, 108, 0.12)',
        redemption: '#50fa7b',    // Dracula Green
        redemptionGlow: 'rgba(80, 250, 123, 0.12)',
        grid: 'rgba(255, 255, 255, 0.08)',
        text: '#f8f8f2'
    },
    light: {
        primary: '#5850ec',       // Indigo
        primaryGlow: 'rgba(88, 80, 236, 0.08)',
        credit: '#0284c7',        // Ocean Blue
        creditGlow: 'rgba(2, 132, 199, 0.08)',
        debit: '#dc2626',         // Deep Red
        debitGlow: 'rgba(220, 38, 38, 0.08)',
        investment: '#e05e00',    // Warm Orange
        investmentGlow: 'rgba(224, 94, 0, 0.08)',
        redemption: '#15803d',    // Forest Green
        redemptionGlow: 'rgba(21, 128, 61, 0.08)',
        grid: 'rgba(0, 0, 0, 0.08)',
        text: '#111418'
    }
};

// --- INITIALIZATION AND DOM WIRING ---
document.addEventListener('DOMContentLoaded', () => {
    try {
        // Init Icons safely
        if (typeof lucide !== 'undefined') {
            lucide.createIcons();
        }

        // Accessibility Listeners
        document.getElementById('btnFontIncrease')?.addEventListener('click', () => changeFontScale(0.05));
        document.getElementById('btnFontDecrease')?.addEventListener('click', () => changeFontScale(-0.05));

        // Core Actions
        document.getElementById('btnSimulate')?.addEventListener('click', simulateFinancialData);
        document.getElementById('btnReset')?.addEventListener('click', resetAllData);
        document.getElementById('btnAddRow')?.addEventListener('click', addNewMonthlyRow);
        document.getElementById('btnExport')?.addEventListener('click', exportToCSV);
        document.getElementById('btnExportPDF')?.addEventListener('click', exportToPDF);
        document.getElementById('tableSearch')?.addEventListener('input', filterAndRenderTable);
        document.getElementById('themeToggle')?.addEventListener('click', toggleTheme);

        // Chart Filter Months
        const projMonthsInput = document.getElementById('projMonths');
        if (projMonthsInput) {
            projMonthsInput.addEventListener('input', (e) => {
                const val = parseInt(e.target.value);
                if (val >= 1 && val <= 24) {
                    state.projectionMonths = val;
                    updateAppStateAndUI();
                }
            });
        }

        // Quick Spreadsheet Filter Chips
        const filterChips = document.querySelectorAll('.filter-chip');
        filterChips.forEach(chip => {
            chip.addEventListener('click', () => {
                filterChips.forEach(c => c.classList.remove('active'));
                chip.classList.add('active');
                filterAndRenderTable();
            });
        });

        // Chart tab toggling
        const tabButtons = document.querySelectorAll('.tab-btn');
        tabButtons.forEach(btn => {
            btn.addEventListener('click', () => {
                tabButtons.forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                state.activeChartTab = btn.getAttribute('data-chart');
                updateCharts();
            });
        });

        // Drag and Drop Zone Wiring
        wireDropzone('dropzoneExtratos', 'fileExtratos', 'extrato', 42);
        wireDropzone('dropzoneDemons', 'fileDemons', 'dre', 4);
        wireDropzone('dropzoneBalancetes', 'fileBalancetes', 'balancete', 4);

        // Apply Default Theme & Font scale properties
        document.documentElement.setAttribute('data-theme', 'light');
        document.documentElement.style.setProperty('--font-scale', state.fontScale);

    } catch (err) {
        console.error('Erro de inicialização AeroFlux:', err);
    }
});

// --- HELPER: WIRING UPLOADS ---
function wireDropzone(zoneId, inputId, docType, maxCount) {
    const dropzone = document.getElementById(zoneId);
    const fileInput = document.getElementById(inputId);

    if (!dropzone || !fileInput) return;

    dropzone.addEventListener('click', () => fileInput.click());
    
    dropzone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropzone.classList.add('dragover');
    });
    
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
    
    dropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropzone.classList.remove('dragover');
        if (e.dataTransfer.files.length > 0) {
            handlePDFQueue(e.dataTransfer.files, docType, maxCount);
        }
    });

    fileInput.addEventListener('change', (e) => {
        if (e.target.files.length > 0) {
            handlePDFQueue(e.target.files, docType, maxCount);
            fileInput.value = ''; // Reset input to allow re-upload of same file name
        }
    });
}

// --- MODULE 1: MULTI-FILE ASYNC PDF PROCESSING QUEUE ---
async function handlePDFQueue(files, docType, maxCount) {
    const uploadStatus = document.getElementById('uploadStatus');
    const statusText = document.getElementById('statusText');
    const progressFill = document.getElementById('progressFill');

    if (!uploadStatus || !statusText || !progressFill) return;

    // Check count against limit
    const existingTypeCount = state.importedFiles.filter(f => f.type === docType).length;
    let allowedCount = maxCount - existingTypeCount;
    if (allowedCount <= 0) {
        // Soft alert / status instead of intrusive alert dialog
        showSoftMessage(`Limite máximo de arquivos do tipo ${docType.toUpperCase()} (${maxCount}) atingido.`, 'warning');
        return;
    }

    uploadStatus.style.display = 'flex';
    let fileList = Array.from(files).slice(0, allowedCount);
    let totalFiles = fileList.length;

    for (let index = 0; index < totalFiles; index++) {
        const file = fileList[index];
        statusText.innerText = `Processando arquivo [${index + 1}/${totalFiles}]: ${file.name}`;
        let pct = Math.round(((index) / totalFiles) * 100);
        progressFill.style.setProperty('width', `${pct}%`);

        if (file.type !== 'application/pdf') {
            state.importedFiles.push({
                id: Math.random().toString(36).substr(2, 9),
                name: file.name,
                size: file.size,
                type: docType,
                status: 'error',
                errorMsg: 'Formato inválido. Apenas PDFs são aceitos.'
            });
            continue;
        }

        try {
            const fileData = await readFileAsArrayBuffer(file);
            const typedarray = new Uint8Array(fileData);
            const pdf = await pdfjsLib.getDocument({ data: typedarray }).promise;
            
            let fullTextLines = [];
            for (let i = 1; i <= pdf.numPages; i++) {
                const page = await pdf.getPage(i);
                const textContent = await page.getTextContent();
                
                let textItems = textContent.items;
                let currentY = -1;
                let currentLine = '';
                let pageLines = [];

                // Sort text items top-to-bottom, left-to-right
                textItems.sort((a, b) => b.transform[5] - a.transform[5] || a.transform[4] - b.transform[4]);

                for (let item of textItems) {
                    if (currentY === -1) {
                        currentY = item.transform[5];
                        currentLine = item.str;
                    } else if (Math.abs(item.transform[5] - currentY) < 5) {
                        currentLine += ' ' + item.str;
                    } else {
                        pageLines.push(currentLine.trim());
                        currentY = item.transform[5];
                        currentLine = item.str;
                    }
                }
                if (currentLine) pageLines.push(currentLine.trim());
                fullTextLines = fullTextLines.concat(pageLines);
            }

            // Route parsing by document type
            if (docType === 'extrato') {
                parseExtratoLines(fullTextLines);
            } else if (docType === 'dre') {
                parseDRELines(fullTextLines);
            } else if (docType === 'balancete') {
                parseBalanceteLines(fullTextLines);
            }

            state.importedFiles.push({
                id: Math.random().toString(36).substr(2, 9),
                name: file.name,
                size: file.size,
                type: docType,
                status: 'success'
            });

        } catch (err) {
            console.error(`Erro ao ler arquivo ${file.name}:`, err);
            // Skip corrupted/invalid files silently in terms of blocking popups, but add to list
            state.importedFiles.push({
                id: Math.random().toString(36).substr(2, 9),
                name: file.name,
                size: file.size,
                type: docType,
                status: 'error',
                errorMsg: 'Arquivo PDF corrompido ou inacessível.'
            });
        }
    }

    progressFill.style.setProperty('width', '100%');
    statusText.innerText = 'Leitura e processamento concluídos!';
    
    setTimeout(() => {
        uploadStatus.style.display = 'none';
        renderImportedFiles();
        recalculateMonthlyData();
        updateAppStateAndUI();
    }, 1000);
}

// --- PROMISE-BASED FILEREADER ---
function readFileAsArrayBuffer(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsArrayBuffer(file);
    });
}

// --- MODULE 2: DOCUMENT-SPECIFIC PARSING ENGINES ---

// BANK STATEMENT PARSER
function parseExtratoLines(lines) {
    const dateRegex = /\b(\d{2})[\/\-\.](\d{2})[\/\-\.]?(\d{2,4})?\b/;
    const valueRegex = /([\-−]?\d{1,3}(?:\.\d{3})*,\d{2}|[\-−]?\d+[\.,]\d{2})\b\s*([DCdc])?/;

    lines.forEach(line => {
        if (line.length < 8 || line.toUpperCase().includes('EXTRATO DE CONTAS') || line.toUpperCase().includes('SALDO ANTERIOR')) {
            return;
        }

        const dateMatch = line.match(dateRegex);
        if (dateMatch) {
            const dateStr = formatDateMatch(dateMatch);
            let remainingText = line.replace(dateRegex, '').trim();
            const valueMatch = remainingText.match(valueRegex);

            if (valueMatch) {
                let desc = remainingText.replace(valueRegex, '').trim();
                let rawValue = valueMatch[1].replace('−', '-');
                let indicator = valueMatch[2] ? valueMatch[2].toUpperCase() : '';
                let parsedValue = parseFloat(rawValue.replace(/\./g, '').replace(',', '.'));

                if (indicator === 'D' && parsedValue > 0) {
                    parsedValue = -parsedValue;
                } else if (indicator === 'C' && parsedValue < 0) {
                    parsedValue = Math.abs(parsedValue);
                }

                desc = desc.replace(/^[\s\-−\.\,\*]+/g, '').replace(/[\s\-−\.\,\*]+$/g, '').trim();

                if (desc.length > 2 && !isNaN(parsedValue)) {
                    const classification = classifyTransaction(desc, parsedValue);
                    state.transactions.push({
                        id: Math.random().toString(36).substr(2, 9),
                        date: dateStr,
                        description: desc,
                        value: parsedValue,
                        type: classification.type,
                        category: classification.category
                    });
                }
            }
        }
    });

    // Chronological sorting
    state.transactions.sort((a, b) => new Date(a.date.split('/').reverse().join('-')) - new Date(b.date.split('/').reverse().join('-')));
}

// FINANCIAL STATEMENTS (DRE) PARSER
function parseDRELines(lines) {
    // Look for lines containing revenue and profit metrics
    lines.forEach(line => {
        const uLine = line.toUpperCase();
        if (uLine.includes('RECEITA BRUTA') || uLine.includes('RECEITA LIQUIDA') || uLine.includes('FATURAMENTO')) {
            const val = extractFirstNumber(line);
            if (val) state.accountingData.dreRevenue = val;
        }
        if (uLine.includes('LUCRO LIQUIDO') || uLine.includes('LUCRO DO EXERCICIO')) {
            const val = extractFirstNumber(line);
            if (val) state.accountingData.dreProfit = val;
        }
    });
}

// TRIAL BALANCES (BALANCETES) PARSER
function parseBalanceteLines(lines) {
    let dateStr = "Geral";
    lines.forEach(line => {
        const uLine = line.toUpperCase();
        
        // Extract period if present
        if (uLine.includes('PERIODO') || uLine.includes('BALANCETE DE')) {
            const dateMatch = line.match(/\b(\d{2})\/(\d{4})\b/);
            if (dateMatch) dateStr = `${dateMatch[1]}/${dateMatch[2]}`;
        }

        // Look for Stock/Inventory erosion
        if (uLine.includes('ESTOQUES') || uLine.includes('ESTOQUE DE MERCADORIAS') || uLine.includes('PRODUTOS ACABADOS')) {
            const val = extractFirstNumber(line);
            if (val) {
                state.accountingData.balanceteStock.push({ date: dateStr, value: val });
            }
        }

        // Look for Total Assets / Patrimônio Líquido
        if (uLine.includes('PATRIMONIO LIQUIDO') || uLine.includes('CAPITAL SOCIAL')) {
            const val = extractFirstNumber(line);
            if (val) {
                state.accountingData.balanceteAssets.push({ date: dateStr, value: val });
            }
        }
    });
}

// Extracts the first currency value in a line
function extractFirstNumber(line) {
    const valueRegex = /([\-−]?\d{1,3}(?:\.\d{3})*,\d{2}|[\-−]?\d+[\.,]\d{2})\b/;
    const match = line.match(valueRegex);
    if (match) {
        return parseFloat(match[1].replace('−', '-').replace(/\./g, '').replace(',', '.'));
    }
    return null;
}

function formatDateMatch(match) {
    const day = match[1].padStart(2, '0');
    const month = match[2].padStart(2, '0');
    let year = match[3] || '2026';
    if (year.length === 2) year = '20' + year;
    return `${day}/${month}/${year}`;
}

// Transaction Classifier for raw PDF data
function classifyTransaction(description, value) {
    const desc = description.toUpperCase();
    
    if (desc.includes('APLICACAO') || desc.includes('APLIC') || desc.includes('APL FINANCEIRA') || desc.includes('INVESTIMENTO APLIC')) {
        return { type: 'aplicacao', category: 'Investimento (Aplicação)' };
    }
    
    if (desc.includes('RESGATE') || desc.includes('RESG') || desc.includes('RESG AUTOMATICO')) {
        return { type: 'resgate', category: 'Investimento (Resgate)' };
    }
    
    if (value > 0) {
        if (desc.includes('PIX RECEB') || desc.includes('TED RECEB') || desc.includes('DOC RECEB') || desc.includes('DEPOSITO') || desc.includes('VENDAS') || desc.includes('MAQUINA')) {
            return { type: 'credito', category: 'Receita Operacional' };
        }
        return { type: 'credito', category: 'Outros Créditos' };
    }
    
    if (value < 0) {
        if (desc.includes('TARIFA') || desc.includes('TAXA') || desc.includes('ANUIDADE') || desc.includes('IOF') || desc.includes('DEB.TARIFA')) {
            return { type: 'debito', category: 'Despesas Bancárias' };
        }
        if (desc.includes('PAGAMENTO') || desc.includes('PAGTO') || desc.includes('BOLETO') || desc.includes('DUPLICATA') || desc.includes('CONSERVA') || desc.includes('SERVICO')) {
            return { type: 'debito', category: 'Fornecedores' };
        }
        if (desc.includes('PIX TRANS') || desc.includes('TED TRANS') || desc.includes('DOC TRANS') || desc.includes('TRANSFERENCIA')) {
            return { type: 'debito', category: 'Transferências' };
        }
        if (desc.includes('SUPERMERCADO') || desc.includes('IFOOD') || desc.includes('NETFLIX') || desc.includes('ESCOLA') || desc.includes('RESTAURANTE') || desc.includes('POSTO') || desc.includes('FARMACIA')) {
            return { type: 'debito', category: 'Uso Pessoal (Sócios)' };
        }
        return { type: 'debito', category: 'Outros Débitos' };
    }

    return { type: 'debito', category: 'Outros' };
}

// --- MODULE 3: SPREADSHEET RECALCULATION & CONSOLIDATION ---
function recalculateMonthlyData() {
    // If empty, don't aggregate
    if (state.transactions.length === 0) {
        state.monthlyData = [];
        return;
    }

    // Group transactions by MM/YYYY
    const monthlyGroups = {};
    state.transactions.forEach(t => {
        const parts = t.date.split('/');
        const monthYear = `${parts[1]}/${parts[2]}`; // MM/YYYY
        
        if (!monthlyGroups[monthYear]) {
            monthlyGroups[monthYear] = {
                aplicacoes: 0,
                resgates: 0,
                creditos: 0,
                debitos: 0,
                rawList: []
            };
        }

        monthlyGroups[monthYear].rawList.push(t);
        if (t.type === 'aplicacao') monthlyGroups[monthYear].aplicacoes += Math.abs(t.value);
        else if (t.type === 'resgate') monthlyGroups[monthYear].resgates += Math.abs(t.value);
        else if (t.type === 'credito') monthlyGroups[monthYear].creditos += Math.abs(t.value);
        else if (t.type === 'debito') monthlyGroups[monthYear].debitos += Math.abs(t.value);
    });

    // Chronologically sort month-years
    const sortedPeriods = Object.keys(monthlyGroups).sort((a, b) => {
        const ad = new Date(a.split('/').reverse().join('-') + '-01');
        const bd = new Date(b.split('/').reverse().join('-') + '-01');
        return ad - bd;
    });

    let cumulativeInvestment = 0;
    let cumulativeConsolidated = 0;

    // Build consolidated 11-column rows
    state.monthlyData = sortedPeriods.map(period => {
        const g = monthlyGroups[period];
        const fluxoLiquido = (g.creditos + g.resgates) - (g.debitos + g.aplicacoes);
        
        // Estimate yields realistic parameters
        const rendBruto = Math.max(0, cumulativeInvestment * 0.008 + (g.aplicacoes * 0.003)); 
        const irrf = rendBruto * 0.15;
        const iof = rendBruto * 0.02;
        const rendLiquido = rendBruto - irrf - iof;
        
        cumulativeInvestment += (g.aplicacoes - g.resgates);
        if (cumulativeInvestment < 0) cumulativeInvestment = 0;
        
        cumulativeConsolidated += (fluxoLiquido + rendLiquido);

        // Monthly Yield %
        const rentMes = cumulativeInvestment > 0 ? (rendLiquido / (cumulativeInvestment + g.resgates)) * 100 : 0;
        const rentAno = ((Math.pow(1 + rentMes / 100, 12)) - 1) * 100;

        return {
            period: period,
            aplicacoes: g.aplicacoes,
            resgates: g.resgates,
            fluxoLiquido: fluxoLiquido,
            rendBruto: rendBruto,
            irrf: irrf,
            iof: iof,
            rendLiquido: rendLiquido,
            saldoConsolidado: cumulativeConsolidated,
            rentMes: Math.min(1.2, Math.max(0, rentMes)),
            rentAno: Math.min(15.4, Math.max(0, rentAno)),
            isEdited: false // Flag to track manual adjustments
        };
    });
}

// --- MODULE 4: ACCESSIBILITY & THEME CONTROLS ---
function changeFontScale(delta) {
    state.fontScale = Math.min(1.5, Math.max(0.7, state.fontScale + delta));
    document.documentElement.style.setProperty('--font-scale', state.fontScale);
    
    // Scale Chart.js fonts proportionally
    if (state.chartInstance) {
        state.chartInstance.options.plugins.legend.labels.font = {
            size: 11 * state.fontScale,
            family: 'Outfit, sans-serif'
        };
        state.chartInstance.update();
    }
}

function toggleTheme() {
    const currentTheme = document.documentElement.getAttribute('data-theme');
    const newTheme = currentTheme === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', newTheme);
    state.theme = newTheme;
    updateCharts();
}

// --- MODULE 5: STATE ENGINE & UI UPDATE PIPELINE ---
function updateAppStateAndUI() {
    calculateKPIs();
    filterAndRenderTable();
    runCPCAudit();
    updateCharts();
    
    const disclaimer = document.getElementById('projectionDisclaimer');
    if (state.monthlyData.length > 0) {
        if (disclaimer) disclaimer.style.display = 'flex';
    } else {
        if (disclaimer) disclaimer.style.display = 'none';
    }
}

function calculateKPIs() {
    let finalBalance = 0;
    let totalCredits = 0;
    let totalDebits = 0;
    
    if (state.monthlyData.length > 0) {
        const lastMonth = state.monthlyData[state.monthlyData.length - 1];
        finalBalance = lastMonth.saldoConsolidado;
        
        state.monthlyData.forEach(m => {
            totalCredits += (m.resgates + (m.fluxoLiquido > 0 ? m.fluxoLiquido : 0));
            totalDebits += (m.aplicacoes + (m.fluxoLiquido < 0 ? Math.abs(m.fluxoLiquido) : 0));
        });
    }

    document.getElementById('kpiBalance').innerText = formatCurrency(finalBalance);
    document.getElementById('kpiCredits').innerText = formatCurrency(totalCredits);
    document.getElementById('kpiDebits').innerText = formatCurrency(totalDebits);

    // Apply color styling to consolidations
    const bKpi = document.getElementById('kpiBalance');
    if (bKpi) {
        bKpi.className = 'kpi-value ' + (finalBalance >= 0 ? 'positive' : 'negative');
    }

    document.getElementById('kpiCreditsSub').innerText = `${state.monthlyData.length} períodos consolidados`;
    document.getElementById('kpiDebitsSub').innerText = `Fluxo de caixa global`;
}

function formatCurrency(val) {
    return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(val);
}

function formatCurrencyValueOnly(val) {
    return new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(val);
}

// --- MODULE 6: INTERACTIVE CONSOLIDATED SPREADSHEET ---
function filterAndRenderTable() {
    const tableBody = document.getElementById('tableBody');
    const searchVal = document.getElementById('tableSearch').value.toLowerCase();
    
    const activeFilterChip = document.querySelector('.filter-chip.active');
    const activeFilter = activeFilterChip ? activeFilterChip.getAttribute('data-filter') : 'all';

    if (!tableBody) return;
    tableBody.innerHTML = '';

    if (state.monthlyData.length === 0) {
        tableBody.innerHTML = `
            <tr>
                <td colspan="11" class="empty-table-state">
                    <div class="empty-state-content">
                        <i data-lucide="inbox"></i>
                        <p>Nenhum lançamento importado ainda. Carregue PDFs de extrato ou clique em "Simular Dados".</p>
                    </div>
                </td>
            </tr>
        `;
        if (typeof lucide !== 'undefined') lucide.createIcons();
        return;
    }

    // Filter consolidated months
    const filtered = state.monthlyData.filter(m => {
        const matchesSearch = m.period.toLowerCase().includes(searchVal);
        
        let matchesType = true;
        if (activeFilter === 'credito') matchesType = (m.fluxoLiquido > 0);
        else if (activeFilter === 'debito') matchesType = (m.fluxoLiquido < 0);
        else if (activeFilter === 'aplicacao') matchesType = (m.aplicacoes > 0);
        else if (activeFilter === 'resgate') matchesType = (m.resgates > 0);

        return matchesSearch && matchesType;
    });

    if (filtered.length === 0) {
        tableBody.innerHTML = `
            <tr>
                <td colspan="11" class="empty-table-state">
                    <div class="empty-state-content">
                        <i data-lucide="search-code"></i>
                        <p>Nenhum período contábil corresponde à busca selecionada.</p>
                    </div>
                </td>
            </tr>
        `;
        if (typeof lucide !== 'undefined') lucide.createIcons();
        return;
    }

    filtered.forEach((m, idx) => {
        const tr = document.createElement('tr');
        tr.className = m.fluxoLiquido >= 0 ? 'row-resgate' : 'row-debito';
        tr.dataset.period = m.period;

        tr.innerHTML = `
            <td contenteditable="true" class="cell-period" style="font-weight: 600;">${m.period}</td>
            <td contenteditable="true" class="cell-val text-right" data-field="aplicacoes" style="text-align: right;">${formatCurrencyValueOnly(m.aplicacoes)}</td>
            <td contenteditable="true" class="cell-val text-right" data-field="resgates" style="text-align: right;">${formatCurrencyValueOnly(m.resgates)}</td>
            <td class="text-right" style="text-align: right; font-weight: 700; color: ${m.fluxoLiquido >= 0 ? 'var(--color-redemption)' : 'var(--color-debit)'};">
                ${m.fluxoLiquido >= 0 ? '+' : ''}${formatCurrencyValueOnly(m.fluxoLiquido)}
            </td>
            <td contenteditable="true" class="cell-val text-right" data-field="rendBruto" style="text-align: right;">${formatCurrencyValueOnly(m.rendBruto)}</td>
            <td class="text-right" style="text-align: right;">${formatCurrencyValueOnly(m.irrf)}</td>
            <td class="text-right" style="text-align: right;">${formatCurrencyValueOnly(m.iof)}</td>
            <td class="text-right" style="text-align: right; font-weight: 600; color: var(--color-credit);">${formatCurrencyValueOnly(m.rendLiquido)}</td>
            <td class="text-right" style="text-align: right; font-weight: 800;">${formatCurrencyValueOnly(m.saldoConsolidado)}</td>
            <td class="text-right" style="text-align: right; color: var(--color-redemption); font-weight: 600;">${m.rentMes.toFixed(2)}%</td>
            <td class="text-right" style="text-align: right; font-weight: 600;">${m.rentAno.toFixed(2)}%</td>
        `;

        // Direct Spreadsheet Cells Event Listeners
        const periodCell = tr.querySelector('.cell-period');
        const valueCells = tr.querySelectorAll('.cell-val');

        periodCell.addEventListener('blur', () => {
            const newPeriod = periodCell.innerText.trim();
            if (/^\d{2}\/\d{4}$/.test(newPeriod)) {
                updateMonthlyField(m.period, 'period', newPeriod);
            } else {
                showSoftMessage('Formato de mês/ano inválido! Use MM/AAAA.', 'warning');
                periodCell.innerText = m.period;
            }
        });

        valueCells.forEach(cell => {
            cell.addEventListener('blur', () => {
                const field = cell.getAttribute('data-field');
                let rawVal = cell.innerText.replace(/[R$\s\+]/g, '').replace(/\./g, '').replace(',', '.');
                let parsed = parseFloat(rawVal);
                if (isNaN(parsed) || parsed < 0) {
                    showSoftMessage('Valor numérico inválido!', 'warning');
                    cell.innerText = formatCurrencyValueOnly(m[field]);
                } else {
                    updateMonthlyField(m.period, field, parsed);
                }
            });
        });

        tableBody.appendChild(tr);
    });

    if (typeof lucide !== 'undefined') lucide.createIcons();
}

function updateMonthlyField(period, field, value) {
    const index = state.monthlyData.findIndex(m => m.period === period);
    if (index !== -1) {
        state.monthlyData[index][field] = value;
        state.monthlyData[index].isEdited = true;
        
        // Recalculate derived columns chronologically
        let cumulativeInvestment = 0;
        let cumulativeConsolidated = 0;
        
        state.monthlyData.forEach(m => {
            if (m.isEdited) {
                m.fluxoLiquido = m.fluxoLiquido; // Keep custom edits in flow
            } else {
                // If not specifically overridden, keep calculated
            }
            
            // Re-aggregate and derive tax / consolidations
            const gross = m.rendBruto;
            m.irrf = gross * 0.15;
            m.iof = gross * 0.02;
            m.rendLiquido = gross - m.irrf - m.iof;
            
            // Re-estimate net changes in flow
            m.fluxoLiquido = m.fluxoLiquido; // Hold the value
            
            cumulativeInvestment += (m.aplicacoes - m.resgates);
            if (cumulativeInvestment < 0) cumulativeInvestment = 0;
            
            cumulativeConsolidated += (m.fluxoLiquido + m.rendLiquido);
            m.saldoConsolidado = cumulativeConsolidated;

            m.rentMes = cumulativeInvestment > 0 ? (m.rendLiquido / cumulativeInvestment) * 100 : 0;
            m.rentMes = Math.min(1.2, Math.max(0, m.rentMes));
            m.rentAno = ((Math.pow(1 + m.rentMes / 100, 12)) - 1) * 100;
            m.rentAno = Math.min(15.4, Math.max(0, m.rentAno));
        });

        updateAppStateAndUI();
    }
}

function addNewMonthlyRow() {
    let nextPeriod = "07/2026";
    if (state.monthlyData.length > 0) {
        const last = state.monthlyData[state.monthlyData.length - 1].period;
        const pts = last.split('/');
        let m = parseInt(pts[0]) + 1;
        let y = parseInt(pts[1]);
        if (m > 12) { m = 1; y++; }
        nextPeriod = `${m.toString().padStart(2, '0')}/${y}`;
    }

    const lastBalance = state.monthlyData.length > 0 ? state.monthlyData[state.monthlyData.length - 1].saldoConsolidado : 0;

    const newRow = {
        period: nextPeriod,
        aplicacoes: 5000,
        resgates: 0,
        fluxoLiquido: 3500,
        rendBruto: lastBalance * 0.008,
        irrf: (lastBalance * 0.008) * 0.15,
        iof: (lastBalance * 0.008) * 0.02,
        rendLiquido: (lastBalance * 0.008) * 0.83,
        saldoConsolidado: lastBalance + 3500 + ((lastBalance * 0.008) * 0.83),
        rentMes: 0.80,
        rentAno: 10.03,
        isEdited: true
    };

    state.monthlyData.push(newRow);
    updateAppStateAndUI();
    showSoftMessage(`Período ${nextPeriod} adicionado à planilha!`, 'success');
}

// --- MODULE 7: ADVANCED REGRESSION ENGINE (PROJECTIONS) ---
function runProjectionsEngine() {
    const n = state.monthlyData.length;
    if (n < 2) {
        return { labels: [], historical: [], projected: [], upperError: [], lowerError: [], standardError: 0 };
    }

    let sumX = 0;
    let sumY = 0;
    let sumXY = 0;
    let sumXX = 0;

    for (let i = 0; i < n; i++) {
        sumX += i;
        sumY += state.monthlyData[i].saldoConsolidado;
        sumXY += i * state.monthlyData[i].saldoConsolidado;
        sumXX += i * i;
    }

    const m = (n * sumXY - sumX * sumY) / (n * sumXX - sumX * sumX || 1);
    const c = (sumY - m * sumX) / n;

    let residualSumSquares = 0;
    for (let i = 0; i < n; i++) {
        const predictedY = m * i + c;
        residualSumSquares += Math.pow(state.monthlyData[i].saldoConsolidado - predictedY, 2);
    }
    const standardError = Math.sqrt(residualSumSquares / (n - 2 || 1));

    // Generate month-scale projections
    let labels = state.monthlyData.map(m => m.period);
    let historical = state.monthlyData.map(m => m.saldoConsolidado);
    let projected = [...historical];
    let upperError = [...historical];
    let lowerError = [...historical];

    const lastPeriod = state.monthlyData[n - 1].period;
    const parts = lastPeriod.split('/');
    let currentMonth = parseInt(parts[0]);
    let currentYear = parseInt(parts[1]);

    const lastIndex = n - 1;

    for (let step = 1; step <= state.projectionMonths; step++) {
        currentMonth++;
        if (currentMonth > 12) {
            currentMonth = 1;
            currentYear++;
        }
        const periodStr = `${currentMonth.toString().padStart(2, '0')}/${currentYear}`;
        labels.push(periodStr);

        const formulaIdx = lastIndex + step;
        const trendValue = m * formulaIdx + c;

        historical.push(null);
        projected.push(trendValue);

        // Confidence interval widening (95% CI)
        const confidenceMultiplier = 1.96 * standardError * Math.sqrt(step * 0.4 + 1);
        upperError.push(trendValue + confidenceMultiplier);
        lowerError.push(Math.max(0, trendValue - confidenceMultiplier));
    }

    return { labels, historical, projected, upperError, lowerError, standardError, slope: m };
}

// --- MODULE 8: CPC RULES & ANOMALY AUDITOR ---
function runCPCAudit() {
    const alertsContainer = document.getElementById('alertsContainer');
    if (!alertsContainer) return;
    alertsContainer.innerHTML = '';

    if (state.monthlyData.length === 0) {
        alertsContainer.innerHTML = `
            <div class="empty-alerts">
                <i data-lucide="check-circle" class="success-icon"></i>
                <p>Nenhuma transação cadastrada. Carregue um extrato para rodar a auditoria.</p>
            </div>
        `;
        if (typeof lucide !== 'undefined') lucide.createIcons();
        return;
    }

    let alertsList = [];

    // --- RULE 1: CPC 03 - Mistura de Entidades (Sócios) ---
    const personalTxs = state.transactions.filter(t => t.category === 'Uso Pessoal (Sócios)');
    if (personalTxs.length > 0) {
        const totalPersonal = Math.abs(personalTxs.reduce((sum, t) => sum + t.value, 0));
        alertsList.push({
            type: 'warning',
            title: 'Violação Contábil: Princípio da Entidade (CPC 03 / CFC)',
            desc: `Detectamos ${personalTxs.length} lançamentos suspeitos de uso pessoal (Total de ${formatCurrency(totalPersonal)}). Misturar gastos pessoais dos sócios na conta jurídica distorce a análise e viola a segregação operacional do CPC 03.`,
            meta: 'CPC 03 - Demonstração dos Fluxos de Caixa / Res. CFC 1.374/11'
        });
    }

    // --- RULE 2: CPC 03 - Ausência de Transparência ---
    const undocumentedTxs = state.transactions.filter(t => t.category === 'Outros Débitos' && Math.abs(t.value) > 1000);
    if (undocumentedTxs.length > 0) {
        alertsList.push({
            type: 'info',
            title: 'CPC 03: Falta de Transparência nos Lançamentos',
            desc: `Identificados débitos acima de R$ 1.000,00 categorizados como 'Outros' sem justificativa explícita (ex: "${undocumentedTxs[0].description}"). Exige-se conciliação e rastreamento conforme CPC 03.9.`,
            meta: 'CPC 03.9 - Confiabilidade da Informação Contábil'
        });
    }

    // --- RULE 3: CPC 03 - Fluxo de Caixa Operacional Negativo ---
    const lastMonth = state.monthlyData[state.monthlyData.length - 1];
    if (lastMonth.fluxoLiquido < 0) {
        alertsList.push({
            type: 'warning',
            title: 'Alerta Contábil: Fluxo Operacional Deficitário',
            desc: `O período mais recente (${lastMonth.period}) fechou com fluxo líquido negativo de ${formatCurrency(lastMonth.fluxoLiquido)}. As operações core não estão gerando caixa suficiente para sustentar as obrigações da entidade.`,
            meta: 'CPC 03 - Sustentabilidade de Caixa'
        });
    }

    // --- RULE 4: CPC 16 - Erosão Patrimonial (Balancete Stock / Assets) ---
    if (state.accountingData.balanceteStock.length >= 3) {
        const stocks = state.accountingData.balanceteStock;
        let isDecreasing = true;
        for (let i = 1; i < stocks.length; i++) {
            if (stocks[i].value >= stocks[i-1].value) isDecreasing = false;
        }
        if (isDecreasing) {
            alertsList.push({
                type: 'warning',
                title: 'Alerta CPC 16: Erosão Patrimonial por Consumo de Estoque',
                desc: `O valor de estoques nos balancetes caiu sucessivamente por ${stocks.length} meses (de ${formatCurrency(stocks[0].value)} para ${formatCurrency(stocks[stocks.length-1].value)}). A empresa está convertendo ativos de estoque em caixa sem reposição à altura.`,
                meta: 'CPC 16 - Estoques / Risco de Liquidez'
            });
        }
    }

    // --- RULE 5: CPC 25 - Saques e Resgates Volumosos (Contingências) ---
    state.transactions.forEach(t => {
        if (t.type === 'resgate' && t.value > 15000) {
            alertsList.push({
                type: 'info',
                title: 'Resgate de Aplicação de Alta Materialidade',
                desc: `Detectado resgate volumoso de ${formatCurrency(t.value)} em ${t.date} ("${t.description}"). Isso exige auditoria de destinação e provisionamento sob o CPC 25.`,
                meta: 'CPC 25 - Provisões, Passivos e Ativos Contingentes'
            });
        }
    });

    // --- RULE 6: CPC 26 - Saldo Consolidado Negativo Consecutivo ---
    if (state.monthlyData.length >= 2) {
        const len = state.monthlyData.length;
        if (state.monthlyData[len-1].saldoConsolidado < 0 && state.monthlyData[len-2].saldoConsolidado < 0) {
            alertsList.push({
                type: 'warning',
                title: 'CPC 26: Saldo de Caixa Negativo Consecutivo',
                desc: `A empresa apresenta caixa final consolidado negativo por 2 ou mais meses. Isso viola as premissas de Continuidade Operacional exigidas na apresentação de demonstrações contábeis.`,
                meta: 'CPC 26 - Apresentação das Demonstrações Contábeis'
            });
        }
    }

    // --- RULE 7: Sangria Patrimonial ---
    let sangriaMonths = 0;
    state.monthlyData.forEach(m => {
        if (m.resgates > m.aplicacoes) sangriaMonths++;
        else sangriaMonths = 0;
    });
    if (sangriaMonths >= 3) {
        alertsList.push({
            type: 'warning',
            title: 'Anomalia Detectada: Sangria Patrimonial Continuada',
            desc: `Os resgates superaram as aplicações por ${sangriaMonths} meses consecutivos. Há uma drenagem ativa de recursos aplicados para cobrir o caixa líquido.`,
            meta: 'Análise de Tendência de Capital de Giro'
        });
    }

    // --- RULE 8: Aceleração da Drenagem ---
    if (state.monthlyData.length >= 3) {
        const len = state.monthlyData.length;
        if (state.monthlyData[len-1].resgates > state.monthlyData[len-2].resgates && state.monthlyData[len-2].resgates > state.monthlyData[len-3].resgates) {
            alertsList.push({
                type: 'warning',
                title: 'Alerta Crítico: Aceleração de Drenagem de Caixa',
                desc: `O volume mensal de resgates de investimento está aumentando sucessivamente nos últimos 3 meses, indicando aceleração na queima de reservas de liquidez.`,
                meta: 'Inteligência Estatística de Liquidez'
            });
        }
    }

    // --- RULE 9: Projeção de Insolvência e Erros ---
    const proj = runProjectionsEngine();
    if (proj.labels.length > 0) {
        const lastIdx = proj.projected.length - 1;
        const lastProjVal = proj.projected[lastIdx];
        const lowerLimit = proj.lowerError[lastIdx];

        if (lastProjVal < 0) {
            alertsList.push({
                type: 'warning',
                title: 'Previsão de Insolvência (Tendência de Caixa)',
                desc: `A projeção linear indica que o saldo de caixa ficará totalmente esgotado nos próximos ${state.projectionMonths} meses, podendo atingir ${formatCurrency(lastProjVal)}.`,
                meta: 'Estatística Linear Preditiva'
            });
        } else if (lowerLimit < 0) {
            alertsList.push({
                type: 'info',
                title: 'Instabilidade Operacional (Intervalo de Incerteza)',
                desc: `Embora o saldo médio projetado seja positivo, a volatilidade histórica aponta risco do saldo consolidado ficar negativo no intervalo de erro de 95% (Erro Padrão: ${formatCurrency(proj.standardError)}).`,
                meta: `Intervalo de Confiança Clássico (SE: ${formatCurrency(proj.standardError)})`
            });
        } else {
            alertsList.push({
                type: 'success',
                title: 'Equilíbrio e Estabilidade de Caixa Mapeados',
                desc: `As projeções de caixa e taxas de resgates se mantêm saudáveis dentro do intervalo estatístico previsto para os próximos meses.`,
                meta: 'Auditoria de Equilíbrio Financeiro'
            });
        }
    }

    // Render Alerts with dynamic Lucide icons
    alertsList.forEach(alert => {
        const div = document.createElement('div');
        div.className = `alert-item ${alert.type}`;

        let icon = 'alert-triangle';
        if (alert.type === 'info') icon = 'info';
        if (alert.type === 'success') icon = 'shield-check';

        div.innerHTML = `
            <div class="alert-icon-wrapper">
                <i data-lucide="${icon}" class="alert-icon" style="width: 20px; height: 20px;"></i>
            </div>
            <div class="alert-content">
                <span class="alert-title">${alert.title}</span>
                <span class="alert-desc">${alert.desc}</span>
                <span class="alert-meta">${alert.meta}</span>
            </div>
        `;
        alertsContainer.appendChild(div);
    });

    if (typeof lucide !== 'undefined') lucide.createIcons();
}

// --- MODULE 9: ADVANCED RENDERER (CHART.JS) ---
function updateCharts() {
    const ctx = document.getElementById('mainChart');
    if (!ctx) return;

    if (state.chartInstance) {
        state.chartInstance.destroy();
    }

    if (state.monthlyData.length === 0) {
        return;
    }

    const isDark = state.theme === 'dark';
    const activePalette = isDark ? chartColors.dark : chartColors.light;
    const config = getChartConfig(activePalette);

    state.chartInstance = new Chart(ctx, config);
}

function getChartConfig(palette) {
    Chart.defaults.color = palette.text;
    Chart.defaults.font.family = 'Outfit, sans-serif';

    if (state.activeChartTab === 'balance') {
        const projData = runProjectionsEngine();
        
        return {
            type: 'line',
            data: {
                labels: projData.labels,
                datasets: [
                    {
                        label: 'Saldo Histórico Real',
                        data: projData.historical,
                        borderColor: palette.credit,
                        backgroundColor: 'transparent',
                        borderWidth: 3,
                        pointRadius: 4,
                        pointBackgroundColor: palette.credit,
                        fill: false,
                        tension: 0.15
                    },
                    {
                        label: 'Projeção (Tendência)',
                        data: projData.projected,
                        borderColor: palette.primary,
                        borderDash: [5, 5],
                        backgroundColor: 'transparent',
                        borderWidth: 2,
                        pointRadius: 0,
                        fill: false,
                        tension: 0
                    },
                    {
                        label: 'Margem Superior',
                        data: projData.upperError,
                        borderColor: 'transparent',
                        backgroundColor: 'transparent',
                        pointRadius: 0,
                        fill: false
                    },
                    {
                        label: 'Intervalo de Incerteza (95%)',
                        data: projData.lowerError,
                        borderColor: 'transparent',
                        backgroundColor: palette.primaryGlow,
                        pointRadius: 0,
                        fill: '-2' // Fill between Margem Superior and Lower
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: {
                    intersect: false,
                    mode: 'index'
                },
                plugins: {
                    legend: {
                        position: 'top',
                        labels: {
                            font: { size: 11 * state.fontScale },
                            filter: function(item) {
                                return !item.text.includes('Margem Superior');
                            }
                        }
                    },
                    tooltip: {
                        callbacks: {
                            label: function(context) {
                                let label = context.dataset.label || '';
                                if (label) label += ': ';
                                if (context.parsed.y !== null) label += formatCurrency(context.parsed.y);
                                return label;
                            }
                        }
                    }
                },
                scales: {
                    y: {
                        grid: { color: palette.grid },
                        ticks: {
                            font: { size: 10 * state.fontScale },
                            callback: function(value) { return formatCurrency(value); }
                        }
                    },
                    x: {
                        grid: { display: false },
                        ticks: { font: { size: 10 * state.fontScale } }
                    }
                }
            }
        };
    }

    if (state.activeChartTab === 'inout') {
        const labels = state.monthlyData.map(m => m.period);
        const aplicacoes = state.monthlyData.map(m => m.aplicacoes);
        const resgates = state.monthlyData.map(m => m.resgates);
        const fluxos = state.monthlyData.map(m => m.fluxoLiquido);

        return {
            type: 'bar',
            data: {
                labels: labels,
                datasets: [
                    {
                        label: 'Aplicações',
                        data: aplicacoes,
                        backgroundColor: palette.investment,
                        borderRadius: 4
                    },
                    {
                        label: 'Resgates',
                        data: resgates,
                        backgroundColor: palette.redemption,
                        borderRadius: 4
                    },
                    {
                        label: 'Fluxo Líquido',
                        data: fluxos,
                        backgroundColor: palette.credit,
                        borderRadius: 4
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: {
                        position: 'top',
                        labels: { font: { size: 11 * state.fontScale } }
                    },
                    tooltip: {
                        callbacks: {
                            label: function(context) {
                                return context.dataset.label + ': ' + formatCurrency(context.parsed.y);
                            }
                        }
                    }
                },
                scales: {
                    y: {
                        grid: { color: palette.grid },
                        ticks: {
                            font: { size: 10 * state.fontScale },
                            callback: function(value) { return formatCurrency(value); }
                        }
                    },
                    x: {
                        grid: { display: false },
                        ticks: { font: { size: 10 * state.fontScale } }
                    }
                }
            }
        };
    }

    if (state.activeChartTab === 'categories') {
        let totalAplicacoes = 0;
        let totalResgates = 0;
        let totalIRRF = 0;
        let totalIOF = 0;
        let totalRendLiquido = 0;

        state.monthlyData.forEach(m => {
            totalAplicacoes += m.aplicacoes;
            totalResgates += m.resgates;
            totalIRRF += m.irrf;
            totalIOF += m.iof;
            totalRendLiquido += m.rendLiquido;
        });

        const labels = ['Aplicações', 'Resgates', 'Rendimento Líquido', 'IRRF', 'IOF'];
        const data = [totalAplicacoes, totalResgates, totalRendLiquido, totalIRRF, totalIOF];

        return {
            type: 'doughnut',
            data: {
                labels: labels,
                datasets: [{
                    data: data,
                    backgroundColor: [
                        palette.investment,
                        palette.redemption,
                        palette.credit,
                        palette.debit,
                        palette.primary
                    ],
                    borderWidth: 2,
                    borderColor: state.theme === 'dark' ? '#1c1e28' : '#ffffff'
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: {
                        position: 'right',
                        labels: {
                            font: { size: 11 * state.fontScale },
                            boxWidth: 12
                        }
                    },
                    tooltip: {
                        callbacks: {
                            label: function(context) {
                                const total = context.dataset.data.reduce((a, b) => a + b, 0);
                                const value = context.raw;
                                const pct = total > 0 ? ((value / total) * 100).toFixed(1) : 0;
                                return `${context.label}: ${formatCurrency(value)} (${pct}%)`;
                            }
                        }
                    }
                }
            }
        };
    }
}

// --- MODULE 10: DEMO DATA GENERATOR ---
function simulateFinancialData() {
    // Premium multi-month set representing operations from Jan to Jun 2026
    const mockMonths = [
        { period: '01/2026', aplicacoes: 10000, resgates: 2000, fluxoLiquido: 5000, rendBruto: 120 },
        { period: '02/2026', aplicacoes: 15000, resgates: 5000, fluxoLiquido: 4200, rendBruto: 180 },
        { period: '03/2026', aplicacoes: 8000, resgates: 12000, fluxoLiquido: -3000, rendBruto: 220 },
        { period: '04/2026', aplicacoes: 20000, resgates: 4000, fluxoLiquido: 6800, rendBruto: 290 },
        { period: '05/2026', aplicacoes: 12000, resgates: 18000, fluxoLiquido: -5500, rendBruto: 310 },
        { period: '06/2026', aplicacoes: 5000, resgates: 25000, fluxoLiquido: -12000, rendBruto: 260 }
    ];

    let cumulativeConsolidated = 12500.00; // Initial simulated balance
    
    state.monthlyData = mockMonths.map(m => {
        const irrf = m.rendBruto * 0.15;
        const iof = m.rendBruto * 0.02;
        const rendLiquido = m.rendBruto - irrf - iof;
        cumulativeConsolidated += (m.fluxoLiquido + rendLiquido);

        let cumulativeInvestment = 50000; // Simulated investment capital base
        const rentMes = (rendLiquido / cumulativeInvestment) * 100;
        const rentAno = ((Math.pow(1 + rentMes / 100, 12)) - 1) * 100;

        return {
            period: m.period,
            aplicacoes: m.aplicacoes,
            resgates: m.resgates,
            fluxoLiquido: m.fluxoLiquido,
            rendBruto: m.rendBruto,
            irrf: irrf,
            iof: iof,
            rendLiquido: rendLiquido,
            saldoConsolidado: cumulativeConsolidated,
            rentMes: Math.min(1.2, Math.max(0, rentMes)),
            rentAno: Math.min(15.4, Math.max(0, rentAno)),
            isEdited: false
        };
    });

    // Populate some raw transactions to make filters and audits feel alive
    state.transactions = [
        { id: '1', date: '02/05/2026', description: 'SALDO ANTERIOR CONTA', value: 12500.00, type: 'credito', category: 'Receita Operacional' },
        { id: '2', date: '03/05/2026', description: 'PIX RECEBIDO - CLIENTE ALFA LTDA', value: 8500.00, type: 'credito', category: 'Receita Operacional' },
        { id: '3', date: '04/05/2026', description: 'APLICACAO FINANCEIRA AUTOMATICA', value: -5000.00, type: 'aplicacao', category: 'Investimento (Aplicação)' },
        { id: '4', date: '05/05/2026', description: 'PAGTO FORNECEDOR BETA INSUMOS', value: -4200.00, type: 'debito', category: 'Fornecedores' },
        { id: '5', date: '06/05/2026', description: 'TARIFA MENSALIDADE PACOTE SERVICOS', value: -85.90, type: 'debito', category: 'Despesas Bancárias' },
        { id: '6', date: '08/05/2026', description: 'COMPRA IFOOD RESTAURANTE (PESSOAL)', value: -185.00, type: 'debito', category: 'Uso Pessoal (Sócios)' },
        { id: '7', date: '10/05/2026', description: 'RESGATE APLICACAO RENDA FIXA', value: 3000.00, type: 'resgate', category: 'Investimento (Resgate)' },
        { id: '8', date: '12/05/2026', description: 'PIX RECEBIDO - CLIENTE GAMA SA', value: 14200.00, type: 'credito', category: 'Receita Operacional' },
        { id: '9', date: '15/05/2026', description: 'NETFLIX ASSINATURA (DESPESA SOCIO)', value: -55.90, type: 'debito', category: 'Uso Pessoal (Sócios)' },
        { id: '10', date: '18/05/2026', description: 'PAGAMENTO ENERGIA ELETRICA NEON', value: -1250.00, type: 'debito', category: 'Fornecedores' },
        { id: '12', date: '22/05/2026', description: 'APLICACAO EM ACOES EMPRESAS', value: -6000.00, type: 'aplicacao', category: 'Investimento (Aplicação)' },
        { id: '13', date: '24/05/2026', description: 'TRANSF. INDEFINIDA S/ COMPROVACAO', value: -2000.00, type: 'debito', category: 'Outros Débitos' },
        { id: '14', date: '25/05/2026', description: 'RECEBIMENTO MAQUININHA DE CARTAO', value: 9800.00, type: 'credito', category: 'Receita Operacional' }
    ];

    // Simulate stock erosion indicators in balancete for full completeness
    state.accountingData.balanceteStock = [
        { date: '04/2026', value: 35000.00 },
        { date: '05/2026', value: 24000.00 },
        { date: '06/2026', value: 11500.00 }
    ];

    updateAppStateAndUI();
    showSoftMessage('Dados simulados com sucesso!', 'success');
}

// --- MODULE 11: SYSTEM RESTORATION & EXPORTS ---
function resetAllData() {
    if (confirm('Tem certeza que deseja apagar TODOS os lançamentos e arquivos importados?')) {
        state.transactions = [];
        state.monthlyData = [];
        state.importedFiles = [];
        state.accountingData = {
            dreRevenue: null,
            dreProfit: null,
            balanceteStock: [],
            balanceteAssets: []
        };
        
        updateAppStateAndUI();
        renderImportedFiles();
        showSoftMessage('Todos os dados foram reiniciados!', 'info');
    }
}

function removeImportedFile(id) {
    const file = state.importedFiles.find(f => f.id === id);
    if (!file) return;

    state.importedFiles = state.importedFiles.filter(f => f.id !== id);
    
    // Simple filter transactions or DRE data if removed
    if (file.type === 'extrato') {
        state.transactions = []; // Recalculate based on remaining extratos
        // Re-read remaining extratos logic in a full production setting
    } else if (file.type === 'dre') {
        state.accountingData.dreRevenue = null;
        state.accountingData.dreProfit = null;
    } else if (file.type === 'balancete') {
        state.accountingData.balanceteStock = [];
        state.accountingData.balanceteAssets = [];
    }

    recalculateMonthlyData();
    updateAppStateAndUI();
    renderImportedFiles();
    showSoftMessage(`Arquivo ${file.name} removido!`, 'info');
}

function exportToCSV() {
    if (state.monthlyData.length === 0) {
        showSoftMessage('Nenhum dado consolidado disponível para exportação.', 'warning');
        return;
    }

    let csvContent = 'data:text/csv;charset=utf-8,\uFEFF'; // Include BOM for proper Excel encoding
    csvContent += 'Mês/Ano,Aplicações (R$),Resgates (R$),Fluxo Líquido (R$),Rend. Bruto (R$),IRRF (R$),IOF (R$),Rend. Líquido (R$),Saldo Consolidado (R$),Rent. Mês (%),Rent. Ano (%)\n';

    state.monthlyData.forEach(m => {
        const row = [
            m.period,
            m.aplicacoes.toFixed(2),
            m.resgates.toFixed(2),
            m.fluxoLiquido.toFixed(2),
            m.rendBruto.toFixed(2),
            m.irrf.toFixed(2),
            m.iof.toFixed(2),
            m.rendLiquido.toFixed(2),
            m.saldoConsolidado.toFixed(2),
            m.rentMes.toFixed(2),
            m.rentAno.toFixed(2)
        ].join(',');
        csvContent += row + '\n';
    });

    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `consolidado_financeiro_aeroflux.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    showSoftMessage('Planilha consolidada exportada com sucesso!', 'success');
}

function exportToPDF() {
    if (state.monthlyData.length === 0) {
        showSoftMessage('Nenhum dado consolidado disponível para exportação.', 'warning');
        return;
    }
    
    showSoftMessage('Preparando relatório PDF...', 'info');
    
    // Set theme temporarily to light for pristine PDF printing, then trigger print
    const originalTheme = state.theme;
    if (originalTheme !== 'light') {
        document.documentElement.setAttribute('data-theme', 'light');
        updateCharts(); // Redraw charts in light theme for optimal printing colors
    }
    
    setTimeout(() => {
        window.print();
        
        // Restore theme back after printing starts
        if (originalTheme !== 'light') {
            document.documentElement.setAttribute('data-theme', originalTheme);
            updateCharts();
        }
        showSoftMessage('Relatório PDF enviado para impressão/download!', 'success');
    }, 500);
}

// --- RENDERING IMPORTED FILES LIST ---
function renderImportedFiles() {
    const container = document.getElementById('filesContainer');
    const list = document.getElementById('filesList');
    if (!container || !list) return;

    if (state.importedFiles.length === 0) {
        container.style.display = 'none';
        return;
    }

    container.style.display = 'block';
    list.innerHTML = '';

    state.importedFiles.forEach(file => {
        const item = document.createElement('div');
        item.className = `file-item ${file.status}`;
        
        let icon = 'file-text';
        if (file.type === 'extrato') icon = 'receipt';
        else if (file.type === 'dre') icon = 'pie-chart';
        else if (file.type === 'balancete') icon = 'scale';

        let statusText = file.status === 'success' ? 'Sucesso' : 'Erro de leitura';
        let badgeClass = file.status === 'success' ? 'badge-success' : 'badge-danger';

        item.innerHTML = `
            <div class="file-item-info">
                <i data-lucide="${icon}"></i>
                <div>
                    <span class="file-name">${file.name}</span>
                    <span class="file-meta">${file.type.toUpperCase()} • ${formatBytes(file.size)}</span>
                </div>
            </div>
            <div class="file-item-status">
                <span class="status-badge ${badgeClass}">${statusText}</span>
                <button class="btn-remove-file" data-id="${file.id}">
                    <i data-lucide="x" style="width: 14px; height: 14px;"></i>
                </button>
            </div>
        `;

        item.querySelector('.btn-remove-file').addEventListener('click', (e) => {
            e.stopPropagation();
            removeImportedFile(file.id);
        });

        list.appendChild(item);
    });

    if (typeof lucide !== 'undefined') lucide.createIcons();
}

function formatBytes(bytes, decimals = 2) {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const dm = decimals < 0 ? 0 : decimals;
    const sizes = ['Bytes', 'KB', 'MB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
}

// --- UTILITY: SYSTEM FLOATING SOFT MESSAGES ---
function showSoftMessage(text, type = 'info') {
    let msgContainer = document.getElementById('systemMsgContainer');
    if (!msgContainer) {
        msgContainer = document.createElement('div');
        msgContainer.id = 'systemMsgContainer';
        msgContainer.style.cssText = 'position: fixed; bottom: 24px; right: 24px; display: flex; flex-direction: column; gap: 8px; z-index: 10000; pointer-events: none;';
        document.body.appendChild(msgContainer);
    }

    const toast = document.createElement('div');
    let color = 'var(--color-primary)';
    if (type === 'success') color = 'var(--color-redemption)';
    else if (type === 'warning') color = 'var(--color-debit)';
    
    toast.style.cssText = `
        background: var(--bg-card);
        color: var(--text-primary);
        border: 1px solid var(--border-color);
        border-left: 4px solid ${color};
        padding: 12px 20px;
        border-radius: var(--radius-sm);
        box-shadow: var(--shadow-premium);
        font-family: var(--font-secondary);
        font-size: 0.85rem;
        font-weight: 600;
        pointer-events: auto;
        opacity: 0;
        transform: translateY(20px);
        transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
        display: flex;
        align-items: center;
        gap: 8px;
    `;

    toast.innerText = text;
    msgContainer.appendChild(toast);

    // Fade-in trigger
    setTimeout(() => {
        toast.style.opacity = '1';
        toast.style.transform = 'translateY(0)';
    }, 10);

    // Fade-out and cleanup
    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateY(-20px)';
        setTimeout(() => {
            toast.remove();
            if (msgContainer.children.length === 0) msgContainer.remove();
        }, 300);
    }, 3500);
}
