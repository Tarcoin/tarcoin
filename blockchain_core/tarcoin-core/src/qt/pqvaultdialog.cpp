// Copyright (c) 2026-present The Tarcoin developers
// Distributed under the MIT software license, see the accompanying
// file COPYING or http://www.opensource.org/licenses/mit-license.php.

#include <qt/pqvaultdialog.h>

#include <interfaces/node.h>
#include <univalue.h>

#include <QApplication>
#include <QClipboard>
#include <QFile>
#include <QFileDialog>
#include <QFormLayout>
#include <QGroupBox>
#include <QHBoxLayout>
#include <QJsonDocument>
#include <QJsonObject>
#include <QLabel>
#include <QLineEdit>
#include <QMessageBox>
#include <QPlainTextEdit>
#include <QPushButton>
#include <QUrl>
#include <QVBoxLayout>

PqVaultDialog::PqVaultDialog(interfaces::Node& node, QWidget* parent)
    : QDialog(parent), m_node(node)
{
    setWindowTitle(tr("Quantum-Safe Vault (TIP-0003 · ML-DSA-87)"));
    setMinimumWidth(620);

    auto* mainLayout = new QVBoxLayout(this);

    auto* infoLabel = new QLabel(
        tr("Generate a Post-Quantum (ML-DSA-87 Witness v2, tar1z...) vault, move TAR from your standard Qt wallet, "
           "and spend anytime after TIP-0003 BIP-9 activation. Always save a backup JSON of your PQ Vault keys."),
        this);
    infoLabel->setWordWrap(true);
    mainLayout->addWidget(infoLabel);

    // 1. PQ Vault Key Management
    auto* keyGroup = new QGroupBox(tr("1. Quantum-Safe Vault Address (tar1z...)"), this);
    auto* keyLayout = new QVBoxLayout(keyGroup);

    auto* addrRow = new QHBoxLayout();
    m_addr_edit = new QLineEdit(this);
    m_addr_edit->setReadOnly(true);
    m_addr_edit->setPlaceholderText(tr("Click 'Generate New tar1z...' or 'Load Backup JSON'"));
    addrRow->addWidget(m_addr_edit);

    auto* copyBtn = new QPushButton(tr("Copy"), this);
    connect(copyBtn, &QPushButton::clicked, this, &PqVaultDialog::onCopyAddress);
    addrRow->addWidget(copyBtn);
    keyLayout->addLayout(addrRow);

    auto* btnRow = new QHBoxLayout();
    auto* genBtn = new QPushButton(tr("Generate New tar1z..."), this);
    auto* saveBtn = new QPushButton(tr("Save Backup JSON"), this);
    auto* loadBtn = new QPushButton(tr("Load Backup JSON"), this);
    auto* balBtn = new QPushButton(tr("Scan Balance"), this);
    connect(genBtn, &QPushButton::clicked, this, &PqVaultDialog::onGenerateVault);
    connect(saveBtn, &QPushButton::clicked, this, &PqVaultDialog::onSaveVault);
    connect(loadBtn, &QPushButton::clicked, this, &PqVaultDialog::onLoadVault);
    connect(balBtn, &QPushButton::clicked, this, &PqVaultDialog::onRefreshBalance);
    btnRow->addWidget(genBtn);
    btnRow->addWidget(saveBtn);
    btnRow->addWidget(loadBtn);
    btnRow->addWidget(balBtn);
    keyLayout->addLayout(btnRow);

    m_balance_label = new QLabel(tr("PQ Vault Balance: (not scanned)"), this);
    keyLayout->addWidget(m_balance_label);
    mainLayout->addWidget(keyGroup);

    // 2. Move from Qt Wallet -> PQ Vault
    auto* moveGroup = new QGroupBox(tr("2. Shift TAR from Qt Wallet to PQ Vault"), this);
    auto* moveLayout = new QHBoxLayout(moveGroup);
    m_move_amount_edit = new QLineEdit(this);
    m_move_amount_edit->setPlaceholderText(tr("Amount in TAR (e.g. 100)"));
    auto* moveBtn = new QPushButton(tr("Send from Qt Wallet to tar1z..."), this);
    connect(moveBtn, &QPushButton::clicked, this, &PqVaultDialog::onMoveFromQtWallet);
    moveLayout->addWidget(m_move_amount_edit);
    moveLayout->addWidget(moveBtn);
    mainLayout->addWidget(moveGroup);

    // 3. Spend from PQ Vault
    auto* sendGroup = new QGroupBox(tr("3. Spend from PQ Vault (ML-DSA-87)"), this);
    auto* sendForm = new QFormLayout(sendGroup);
    m_send_to_edit = new QLineEdit(this);
    m_send_to_edit->setPlaceholderText(tr("Recipient tar1q... or tar1z..."));
    m_send_amount_edit = new QLineEdit(this);
    m_send_amount_edit->setPlaceholderText(tr("Amount in TAR (fee 0.005 TAR)"));
    auto* sendBtn = new QPushButton(tr("Sign with ML-DSA-87 & Broadcast"), this);
    connect(sendBtn, &QPushButton::clicked, this, &PqVaultDialog::onSendFromPqVault);
    sendForm->addRow(tr("Pay To:"), m_send_to_edit);
    sendForm->addRow(tr("Amount:"), m_send_amount_edit);
    sendForm->addRow(sendBtn);
    mainLayout->addWidget(sendGroup);

    // Status Log
    m_status_log = new QPlainTextEdit(this);
    m_status_log->setReadOnly(true);
    m_status_log->setMaximumHeight(110);
    mainLayout->addWidget(m_status_log);
}

void PqVaultDialog::setActiveWalletName(const QString& wallet_name)
{
    m_wallet_name = wallet_name;
}

void PqVaultDialog::logStatus(const QString& msg)
{
    m_status_log->appendPlainText(msg);
}

void PqVaultDialog::onGenerateVault()
{
    try {
        UniValue params(UniValue::VARR);
        UniValue res = m_node.executeRpc("tip3_genaddress", params, "/");
        m_addr_edit->setText(QString::fromStdString(res["address"].get_str()));
        m_pubkey_hex = QString::fromStdString(res["pubkey"].get_str());
        m_privkey_hex = QString::fromStdString(res["privkey"].get_str());
        m_balance_label->setText(tr("PQ Vault Balance: 0.00000000 TAR"));
        logStatus(tr("Generated new ML-DSA-87 Vault: %1\nIMPORTANT: Click 'Save Backup JSON' before sending funds!").arg(m_addr_edit->text()));
    } catch (const std::exception& e) {
        QMessageBox::warning(this, tr("Error"), QString::fromUtf8(e.what()));
    } catch (const UniValue& err) {
        QMessageBox::warning(this, tr("RPC Error"), QString::fromStdString(err["message"].isStr() ? err["message"].get_str() : err.write()));
    }
}

void PqVaultDialog::onCopyAddress()
{
    if (m_addr_edit->text().isEmpty()) return;
    QApplication::clipboard()->setText(m_addr_edit->text());
    logStatus(tr("Copied PQ address to clipboard."));
}

void PqVaultDialog::onSaveVault()
{
    if (m_addr_edit->text().isEmpty() || m_privkey_hex.isEmpty()) {
        QMessageBox::information(this, tr("Nothing to save"), tr("Generate or load a PQ Vault first."));
        return;
    }
    QString path = QFileDialog::getSaveFileName(this, tr("Save PQ Vault Backup"), "tarcoin-pq-vault.json", tr("JSON Files (*.json)"));
    if (path.isEmpty()) return;

    QJsonObject obj;
    obj["tip"] = "TIP-0003-MLDSA87";
    obj["address"] = m_addr_edit->text();
    obj["pubkey"] = m_pubkey_hex;
    obj["privkey"] = m_privkey_hex;

    QFile f(path);
    if (!f.open(QIODevice::WriteOnly)) {
        QMessageBox::warning(this, tr("Save Failed"), tr("Could not write file."));
        return;
    }
    f.write(QJsonDocument(obj).toJson(QJsonDocument::Indented));
    logStatus(tr("Saved PQ Vault backup to %1").arg(path));
}

void PqVaultDialog::onLoadVault()
{
    QString path = QFileDialog::getOpenFileName(this, tr("Load PQ Vault Backup"), "", tr("JSON Files (*.json)"));
    if (path.isEmpty()) return;

    QFile f(path);
    if (!f.open(QIODevice::ReadOnly)) {
        QMessageBox::warning(this, tr("Load Failed"), tr("Could not open file."));
        return;
    }
    QJsonDocument doc = QJsonDocument::fromJson(f.readAll());
    QJsonObject obj = doc.object();
    if (!obj.contains("address") || !obj.contains("pubkey") || !obj.contains("privkey")) {
        QMessageBox::warning(this, tr("Invalid Backup"), tr("JSON file is missing address, pubkey, or privkey."));
        return;
    }
    m_addr_edit->setText(obj["address"].toString());
    m_pubkey_hex = obj["pubkey"].toString();
    m_privkey_hex = obj["privkey"].toString();
    logStatus(tr("Loaded PQ Vault: %1").arg(m_addr_edit->text()));
    onRefreshBalance();
}

void PqVaultDialog::onRefreshBalance()
{
    QString addr = m_addr_edit->text().trimmed();
    if (addr.isEmpty()) return;
    try {
        UniValue scanobj(UniValue::VARR);
        scanobj.push_back(QString("addr(%1)").arg(addr).toStdString());
        UniValue params(UniValue::VARR);
        params.push_back("start");
        params.push_back(scanobj);
        UniValue res = m_node.executeRpc("scantxoutset", params, "/");
        double total = res["total_amount"].get_real();
        m_balance_label->setText(tr("PQ Vault Balance: %1 TAR (%2 UTXOs)")
            .arg(QString::number(total, 'f', 8))
            .arg(res["unspents"].size()));
        logStatus(tr("Scanned UTXO set: %1 TAR").arg(QString::number(total, 'f', 8)));
    } catch (const std::exception& e) {
        logStatus(tr("Scan error: %1").arg(QString::fromUtf8(e.what())));
    } catch (const UniValue& err) {
        logStatus(tr("Scan RPC error: %1").arg(QString::fromStdString(err.write())));
    }
}

void PqVaultDialog::onMoveFromQtWallet()
{
    QString addr = m_addr_edit->text().trimmed();
    if (addr.isEmpty()) {
        QMessageBox::warning(this, tr("No PQ Address"), tr("Generate or load a PQ Vault address first."));
        return;
    }
    bool ok = false;
    double amt = m_move_amount_edit->text().trimmed().toDouble(&ok);
    if (!ok || amt <= 0) {
        QMessageBox::warning(this, tr("Invalid Amount"), tr("Enter a positive TAR amount."));
        return;
    }
    try {
        std::string uri = m_wallet_name.isEmpty()
            ? "/"
            : "/wallet/" + QUrl::toPercentEncoding(m_wallet_name).toStdString();
        UniValue params(UniValue::VARR);
        params.push_back(addr.toStdString());
        params.push_back(amt);
        UniValue txid = m_node.executeRpc("sendtoaddress", params, uri);
        logStatus(tr("Sent %1 TAR from Qt wallet to PQ Vault! TXID: %2")
            .arg(QString::number(amt, 'f', 8))
            .arg(QString::fromStdString(txid.get_str())));
        m_move_amount_edit->clear();
    } catch (const std::exception& e) {
        QMessageBox::warning(this, tr("Send Failed"), QString::fromUtf8(e.what()));
    } catch (const UniValue& err) {
        QMessageBox::warning(this, tr("RPC Error"), QString::fromStdString(err["message"].isStr() ? err["message"].get_str() : err.write()));
    }
}

void PqVaultDialog::onSendFromPqVault()
{
    QString addr = m_addr_edit->text().trimmed();
    QString dest = m_send_to_edit->text().trimmed();
    if (addr.isEmpty() || m_privkey_hex.isEmpty() || m_pubkey_hex.isEmpty()) {
        QMessageBox::warning(this, tr("Missing Keys"), tr("Load or generate a PQ Vault with private key first."));
        return;
    }
    bool ok = false;
    double amt = m_send_amount_edit->text().trimmed().toDouble(&ok);
    if (dest.isEmpty() || !ok || amt <= 0) {
        QMessageBox::warning(this, tr("Invalid Input"), tr("Enter a valid recipient address and positive TAR amount."));
        return;
    }

    try {
        UniValue scanobj(UniValue::VARR);
        scanobj.push_back(QString("addr(%1)").arg(addr).toStdString());
        UniValue scanParams(UniValue::VARR);
        scanParams.push_back("start");
        scanParams.push_back(scanobj);
        UniValue scanRes = m_node.executeRpc("scantxoutset", scanParams, "/");
        const UniValue& unspents = scanRes["unspents"];
        if (unspents.empty()) {
            QMessageBox::warning(this, tr("Empty Vault"), tr("No spendable UTXOs found for this PQ Vault."));
            return;
        }

        // Select first UTXO that covers amount + 0.005 TAR fee
        const double fee = 0.005;
        int selectedIdx = -1;
        double selectedAmt = 0.0;
        for (size_t i = 0; i < unspents.size(); ++i) {
            double uAmt = unspents[i]["amount"].get_real();
            if (uAmt >= amt + fee) {
                selectedIdx = static_cast<int>(i);
                selectedAmt = uAmt;
                break;
            }
        }
        if (selectedIdx < 0) {
            QMessageBox::warning(this, tr("Insufficient UTXO"), tr("No single UTXO covers amount + 0.005 TAR fee."));
            return;
        }

        UniValue inputs(UniValue::VARR);
        UniValue inObj(UniValue::VOBJ);
        inObj.pushKV("txid", unspents[selectedIdx]["txid"].get_str());
        inObj.pushKV("vout", unspents[selectedIdx]["vout"].getInt<int>());
        inputs.push_back(inObj);

        UniValue outputs(UniValue::VOBJ);
        outputs.pushKV(dest.toStdString(), amt);
        double change = selectedAmt - amt - fee;
        if (change > 0.00001) {
            outputs.pushKV(addr.toStdString(), change);
        }

        UniValue createParams(UniValue::VARR);
        createParams.push_back(inputs);
        createParams.push_back(outputs);
        UniValue rawHex = m_node.executeRpc("createrawtransaction", createParams, "/");

        UniValue signParams(UniValue::VARR);
        signParams.push_back(rawHex.get_str());
        signParams.push_back(0);
        signParams.push_back(selectedAmt);
        signParams.push_back(m_privkey_hex.toStdString());
        signParams.push_back(m_pubkey_hex.toStdString());
        UniValue signedRes = m_node.executeRpc("tip3_signtx", signParams, "/");

        UniValue sendParams(UniValue::VARR);
        sendParams.push_back(signedRes["hex"].get_str());
        UniValue txid = m_node.executeRpc("sendrawtransaction", sendParams, "/");

        logStatus(tr("PQ Transaction Broadcast! TXID: %1").arg(QString::fromStdString(txid.get_str())));
        m_send_amount_edit->clear();
    } catch (const std::exception& e) {
        QMessageBox::warning(this, tr("PQ Send Failed"), QString::fromUtf8(e.what()));
    } catch (const UniValue& err) {
        QMessageBox::warning(this, tr("RPC Error"), QString::fromStdString(err["message"].isStr() ? err["message"].get_str() : err.write()));
    }
}
