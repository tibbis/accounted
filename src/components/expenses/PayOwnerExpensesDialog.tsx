'use client'

import { useEffect, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFailure,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  useDialogFailure,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useToast } from '@/components/ui/use-toast'
import { failureDescription } from '@/lib/browser/action-failure'
import { answerOf } from '@/lib/browser/answer'
import { downloadFile } from '@/lib/browser/download-file'
import type { ErrorLocale } from '@/lib/errors/get-error-message'
import type { OwnerReimbursementPrefill } from '@/lib/payments/orders/owner-reimbursement'
import { formatCurrency } from '@/lib/utils'

const DOOR = '/api/payments/owner-reimbursement'

/**
 * "Betala ut utlägg": a pain.001 file that pays the owner's 2893 balance to
 * the private account typed here. Mounted per opening. Books nothing: the
 * bank row does, when it arrives.
 */
export default function PayOwnerExpensesDialog({
  counterAccount,
  onClose,
}: {
  counterAccount: string
  onClose: () => void
}) {
  const t = useTranslations('expense_claims')
  const tFile = useTranslations('common')
  const locale = useLocale() as ErrorLocale
  const { toast } = useToast()
  const [owed, setOwed] = useState<OwnerReimbursementPrefill | null>(null)
  const [name, setName] = useState('')
  const [clearing, setClearing] = useState('')
  const [account, setAccount] = useState('')
  const [downloading, setDownloading] = useState(false)
  const [failure, setFailure] = useDialogFailure()

  useEffect(() => {
    let closed = false
    void answerOf<{ data: OwnerReimbursementPrefill }>(fetch(DOOR)).then(({ ok, result }) => {
      if (closed) return
      if (!ok || !result.data) return setFailure(t('owner_file_load_failed'))
      setOwed(result.data)
      setName(result.data.payee_name ?? '')
      setClearing(result.data.clearing ?? '')
      setAccount(result.data.account ?? '')
    })
    return () => {
      closed = true
    }
  }, [setFailure, t])

  async function download() {
    setFailure(null)
    setDownloading(true)
    const result = await downloadFile({
      url: DOOR,
      filename: 'pain001_utlagg.xml',
      preferServerFilename: true,
      postJson: { name, clearing, account },
      locale,
    })
    setDownloading(false)
    if (!result.ok) {
      setFailure(failureDescription(result, { timeout: tFile('download_timeout'), network: tFile('download_network') }))
      return
    }
    toast({ title: t('owner_file_done') })
    onClose()
  }

  const ready = owed !== null && owed.amount > 0 && name.trim() && clearing.trim() && account.trim()

  return (
    <Dialog open onOpenChange={(open) => !open && !downloading && onClose()}>
      <DialogContent size="confirm">
        <DialogHeader>
          <DialogTitle>{t('pay_owner_expenses')}</DialogTitle>
          <DialogDescription>{t('owner_file_help', { account: counterAccount })}</DialogDescription>
        </DialogHeader>
        {/* data-ph-mask: the owner's name and private account are user data. */}
        <div className="space-y-4" data-ph-mask="">
          {owed && (
            <p className="flex justify-between text-sm">
              <span>{t('owner_file_amount')}</span>
              <span className="tabular-nums">{owed.amount > 0 ? formatCurrency(owed.amount) : t('owner_file_nothing')}</span>
            </p>
          )}
          <div className="space-y-2">
            <Label htmlFor="owner_file_name">{t('owner_file_name')}</Label>
            <Input id="owner_file_name" value={name} maxLength={70} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="owner_file_clearing">{t('owner_file_clearing')}</Label>
              <Input id="owner_file_clearing" inputMode="numeric" value={clearing} onChange={(e) => setClearing(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="owner_file_account">{t('owner_file_account')}</Label>
              <Input id="owner_file_account" inputMode="numeric" value={account} onChange={(e) => setAccount(e.target.value)} />
            </div>
          </div>
        </div>
        <DialogFooter>
          {failure && <DialogFailure>{failure}</DialogFailure>}
          <Button type="button" variant="ghost" onClick={onClose} disabled={downloading}>
            {t('form_cancel')}
          </Button>
          <Button type="button" onClick={() => void download()} disabled={!ready} loading={downloading}>
            {t('owner_file_action')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
